import { createClient } from
  "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://tzasyqkbgyzaaxjfmsnz.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_NGMdyqsufIIDa8jpLS6KJQ_rNlrb4la";
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

const $ = (s) => document.querySelector(s);
const view = $("#view");
const authPanel = $("#authPanel");
const appPanel = $("#appPanel");
const dialog = $("#bookDialog");

let user = null;
let books = [];
let skills = [];
let ranges = [];
let states = [];
let logs = [];
let currentView = "today";

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function daysBetween(a, b) {
  return Math.ceil((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 86400000);
}
function bookSkills(bookId) {
  return skills.filter(s => s.book_id === bookId && s.enabled);
}
function bookRanges(bookId) {
  return ranges.filter(r => r.book_id === bookId && r.active);
}
function rangeStates(rangeId) {
  return states.filter(s => s.range_id === rangeId);
}
function itemCount(range) {
  return range.end_no - range.start_no + 1;
}
function message(text, target = "#authMessage") {
  const el = $(target);
  if (el) el.textContent = text;
}
function showError(error) {
  console.error(error);
  alert(error?.message || "処理に失敗しました。");
}

async function refreshData() {
  const [b, sk, r, st, lg] = await Promise.all([
    supabase.from("books").select("*").order("created_at"),
    supabase.from("book_skills").select("*").order("sort_order"),
    supabase.from("study_ranges").select("*").order("start_no"),
    supabase.from("range_skill_states").select("*"),
    supabase.from("study_logs").select("*").order("studied_at", { ascending: false })
  ]);
  for (const x of [b, sk, r, st, lg]) if (x.error) throw x.error;
  books = b.data;
  skills = sk.data;
  ranges = r.data;
  states = st.data;
  logs = lg.data;
  render();
}
function setSignedIn(session) {
  user = session?.user ?? null;
  authPanel.classList.toggle("hidden", !!user);
  appPanel.classList.toggle("hidden", !user);
  $("#signOutBtn").classList.toggle("hidden", !user);
  $("#userLabel").textContent = user?.email || "ログインしてください";
  if (user) refreshData().catch(showError);
}
supabase.auth.getSession().then(({ data }) => setSignedIn(data.session));
supabase.auth.onAuthStateChange((_event, session) => setSignedIn(session));

$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  message("送信中…");
  const email = $("#emailInput").value.trim();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: location.href.split("#")[0] }
  });
  message(error ? error.message : "ログイン用リンクをメールで確認してください。");
});
$("#signOutBtn").addEventListener("click", async () => {
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) showError(error);
});
document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    currentView = button.dataset.view;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b === button));
    render();
  });
});

function bookSummary(book) {
  const rs = bookRanges(book.id);
  const learned = rs.filter(r => !!r.first_studied_at)
    .reduce((sum, r) => sum + itemCount(r), 0);
  const mastered = rs.filter(r => {
    const enabled = bookSkills(book.id);
    const ss = rangeStates(r.id);
    return enabled.length > 0 &&
      enabled.every(skill => ss.find(s => s.skill_id === skill.id)?.mastered_at);
  }).reduce((sum, r) => sum + itemCount(r), 0);
  return { rs, learned, mastered, pct: Math.round(mastered / book.total_items * 100) };
}

function recommendedNewItems(book) {
  const rs = bookRanges(book.id);
  const unlearned = rs.filter(r => !r.first_studied_at);
  const remainingItems = unlearned.reduce((n, r) => n + itemCount(r), 0);
  if (!remainingItems) return 0;
  const finalReviewSpan = (book.review_intervals_days || [1, 2, 4, 7, 7])
    .reduce((a, b) => a + b, 0);
  const lastNewDay = addDays(book.target_on, -finalReviewSpan);
  const daysForNew = Math.max(1, daysBetween(todayISO(), lastNewDay) + 1);
  return Math.min(remainingItems, Math.ceil(remainingItems / daysForNew));
}

function render() {
  if (!user) return;
  if (currentView === "books") renderBooks();
  else if (currentView === "stats") renderStats();
  else renderToday();
}

function renderToday() {
  const today = todayISO();
  const dueByRange = new Map();
  for (const state of states) {
    if (state.due_on && state.due_on <= today) {
      const list = dueByRange.get(state.range_id) || [];
      list.push(state);
      dueByRange.set(state.range_id, list);
    }
  }
  const tasks = [];
  for (const book of books) {
    for (const range of bookRanges(book.id)) {
      const due = dueByRange.get(range.id) || [];
      const isNew = !range.first_studied_at;
      if (isNew || due.length) tasks.push({ book, range, due, isNew });
    }
  }

  const overdueCount = [...dueByRange.values()].flat().filter(s => s.due_on < today).length;
  const newPlan = books.reduce((n, b) => n + recommendedNewItems(b), 0);
  const dueWords = [...dueByRange.keys()].reduce((n, id) => {
    const r = ranges.find(x => x.id === id);
    return n + (r ? itemCount(r) : 0);
  }, 0);

  view.innerHTML = `
    <section class="panel">
      <h2>今日の学習</h2>
      <p>新規学習の目安：<strong>${newPlan}語</strong>　
         復習対象：約<strong>${dueWords}語</strong></p>
      <p>${overdueCount
        ? `<span class="badge danger">期限超過の評価項目 ${overdueCount}件</span>`
        : `<span class="badge good">期限超過なし</span>`}</p>
      <p class="small muted">新規量は目標日までの初回学習量から計算した目安です。将来の復習集中や学習時間はまだ予測に含みません。</p>
    </section>
    ${tasks.length ? tasks.map(t => taskHTML(t)).join("") :
      `<section class="panel">今日のタスクはありません。</section>`}
  `;
  bindTaskButtons();
}
function taskHTML({ book, range, due, isNew }) {
  const overdue = due.some(s => s.due_on < todayISO());
  const skillList = isNew ? bookSkills(book.id) :
    bookSkills(book.id).filter(k => due.some(s => s.skill_id === k.id));
  return `
    <section class="card task ${overdue ? "overdue" : ""}">
      <div class="range-title">${esc(book.name)}：${range.start_no}〜${range.end_no}番</div>
      <p class="muted">${isNew ? "初回学習" : overdue ? "期限超過の復習" : "今日の復習"} ・ ${itemCount(range)}語</p>
      <button data-action="toggle" data-id="${range.id}">結果を記録</button>
      <div id="form-${range.id}" class="hidden"></div>
    </section>`;
}
function bindTaskButtons() {
  view.querySelectorAll('[data-action="toggle"]').forEach(btn => {
    btn.addEventListener("click", () => {
      const range = ranges.find(r => r.id === btn.dataset.id);
      const book = books.find(b => b.id === range.book_id);
      const isNew = !range.first_studied_at;
      const dueIds = new Set(rangeStates(range.id)
        .filter(s => s.due_on && s.due_on <= todayISO()).map(s => s.skill_id));
      const relevantSkills = isNew ? bookSkills(book.id) :
        bookSkills(book.id).filter(s => dueIds.has(s.id));
      const form = $(`#form-${range.id}`);
      form.classList.toggle("hidden");
      if (!form.innerHTML) {
        form.innerHTML = `
          <form class="resultForm" data-range="${range.id}" data-new="${isNew}">
            ${relevantSkills.map(skill => `
              <fieldset>
                <legend>${esc(skill.label)}</legend>
                <div class="radio-row">
                  <label><input required type="radio" name="${skill.id}" value="solid">覚えていた</label>
                  <label><input type="radio" name="${skill.id}" value="hesitated">少し迷った</label>
                  <label><input type="radio" name="${skill.id}" value="forgot">思い出せなかった</label>
                </div>
              </fieldset>`).join("")}
            <button type="submit">保存</button>
          </form>`;
        form.querySelector("form").addEventListener("submit", saveResult);
      }
    });
  });
}
async function saveResult(e) {
  e.preventDefault();
  const form = e.currentTarget;
  const range = ranges.find(r => r.id === form.dataset.range);
  const book = books.find(b => b.id === range.book_id);
  const isNew = form.dataset.new === "true";
  const resultBySkill = {};
  const updates = [];

  for (const input of form.querySelectorAll('input[type="radio"]:checked')) {
    const skill = skills.find(s => s.id === input.name);
    const old = states.find(s => s.range_id === range.id && s.skill_id === skill.id);
    if (!old) throw new Error("評価状態がありません。画面を再読み込みしてください。");

    const outcome = input.value;
    let stage = old.stage;
    let dueOn = null;
    let masteredAt = null;

    if (outcome === "solid") {
      stage += 1;
      if (stage >= book.review_intervals_days.length) {
        masteredAt = new Date().toISOString();
      } else {
        dueOn = addDays(todayISO(), book.review_intervals_days[stage - 1]);
      }
    } else {
      if (outcome === "forgot") stage = 0;
      dueOn = addDays(todayISO(), 1);
    }

    resultBySkill[skill.code] = outcome;
    updates.push({
      id: old.id,
      user_id: user.id,
      stage,
      due_on: dueOn,
      mastered_at: masteredAt,
      last_result: outcome,
      updated_at: new Date().toISOString()
    });
  }

  if (!Object.keys(resultBySkill).length) return;
  if (isNew) {
    const { error: logError } = await supabase.from("study_logs").insert({
      user_id: user.id,
      book_id: book.id,
      range_id: range.id,
      range_start_no: range.start_no,
      range_end_no: range.end_no,
      items_count: itemCount(range)
    });
    if (logError) return showError(logError);

    const { error: rangeError } = await supabase.from("study_ranges")
      .update({ first_studied_at: new Date().toISOString() }).eq("id", range.id);
    if (rangeError) return showError(rangeError);
  }

  const { error: eventError } = await supabase.from("review_events").insert({
    user_id: user.id,
    book_id: book.id,
    range_id: range.id,
    range_start_no: range.start_no,
    range_end_no: range.end_no,
    event_type: isNew ? "initial_check" : "review",
    skill_results: resultBySkill
  });
  if (eventError) return showError(eventError);

  for (const update of updates) {
    const { id, ...values } = update;
    const { error } = await supabase.from("range_skill_states")
      .update(values).eq("id", id);
    if (error) return showError(error);
  }
  await refreshData();
}

function renderBooks() {
  view.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>単語帳</h2><button id="addBook">追加</button>
    </div>
    ${books.length ? books.map(book => {
      const s = bookSummary(book);
      const remaining = Math.max(0, daysBetween(todayISO(), book.target_on));
      return `<article class="card">
        <div class="row" style="justify-content:space-between">
          <h3>${esc(book.name)}</h3>
          <div class="row">
            <button class="secondary" data-edit="${book.id}">編集</button>
            <button class="secondary" data-delete="${book.id}">削除</button>
          </div>
        </div>
        <p>${s.learned}/${book.total_items}語 学習済み　
           習得済み ${s.mastered}語　目標まで ${remaining}日</p>
        <div class="bar"><span style="width:${s.pct}%"></span></div>
        <p class="small muted">範囲 ${book.range_size}語ごと ・ 習得率 ${s.pct}%</p>
      </article>`;
    }).join("") : `<section class="panel">単語帳を追加してください。</section>`}
  `;
  $("#addBook").addEventListener("click", () => openBookDialog());
  view.querySelectorAll("[data-edit]").forEach(b =>
    b.addEventListener("click", () => openBookDialog(books.find(x => x.id === b.dataset.edit))));
  view.querySelectorAll("[data-delete]").forEach(b =>
    b.addEventListener("click", () => deleteBook(b.dataset.delete)));
}
function openBookDialog(book = null) {
  $("#bookDialogTitle").textContent = book ? "単語帳を編集" : "単語帳を追加";
  $("#bookId").value = book?.id || "";
  $("#bookName").value = book?.name || "";
  $("#bookStart").value = book?.start_on || todayISO();
  $("#bookTarget").value = book?.target_on || addDays(todayISO(), 30);
  $("#bookTotal").value = book?.total_items || "";
  $("#bookRangeSize").value = book?.range_size || "";
  $("#bookSkills").value = book
    ? bookSkills(book.id).map(s => s.label).join(",")
    : "英語→日本語,日本語→英語,スペル";
  dialog.showModal();
}
$("#cancelBook").addEventListener("click", () => dialog.close());
$("#bookForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const id = $("#bookId").value;
    const payload = {
      user_id: user.id,
      name: $("#bookName").value.trim(),
      start_on: $("#bookStart").value,
      target_on: $("#bookTarget").value,
      total_items: Number($("#bookTotal").value),
      range_size: Number($("#bookRangeSize").value)
    };
    if (payload.target_on < payload.start_on) throw new Error("目標日は開始日以降にしてください。");

    if (id) {
      const { error } = await supabase.from("books").update({
        name: payload.name,
        start_on: payload.start_on,
        target_on: payload.target_on,
        total_items: payload.total_items,
        range_size: payload.range_size,
        updated_at: new Date().toISOString()
      }).eq("id", id);
      if (error) throw error;
    } else {
      const { data: book, error } = await supabase.from("books")
        .insert(payload).select().single();
      if (error) throw error;

      const labels = $("#bookSkills").value.split(",").map(x => x.trim()).filter(Boolean);
      if (!labels.length) throw new Error("評価項目を1つ以上入力してください。");

      const { data: newSkills, error: skillError } = await supabase.from("book_skills")
        .insert(labels.map((label, i) => ({
          user_id: user.id, book_id: book.id, code: `skill_${i + 1}`,
          label, sort_order: i
        }))).select();
      if (skillError) throw skillError;

      const newRanges = [];
      for (let start = 1; start <= book.total_items; start += book.range_size) {
        newRanges.push({
          user_id: user.id,
          book_id: book.id,
          start_no: start,
          end_no: Math.min(start + book.range_size - 1, book.total_items)
        });
      }
      const { data: insertedRanges, error: rangeError } = await supabase.from("study_ranges")
        .insert(newRanges).select();
      if (rangeError) throw rangeError;

      const initialStates = insertedRanges.flatMap(r =>
        newSkills.map(s => ({
          user_id: user.id, book_id: book.id, range_id: r.id, skill_id: s.id
        }))
      );
      const { error: stateError } = await supabase.from("range_skill_states").insert(initialStates);
      if (stateError) throw stateError;
    }
    dialog.close();
    await refreshData();
  } catch (error) {
    showError(error);
  }
});
async function deleteBook(id) {
  if (!confirm("この単語帳と関連する学習記録を削除します。よろしいですか？")) return;
  const { error } = await supabase.from("books").delete().eq("id", id);
  if (error) return showError(error);
  await refreshData();
}

function renderStats() {
  const totalReviews = books.map(b => b.id);
  const mastered = books.reduce((n, b) => n + bookSummary(b).mastered, 0);
  const learned = books.reduce((n, b) => n + bookSummary(b).learned, 0);
  const overdue = states.filter(s => s.due_on && s.due_on < todayISO()).length;
  view.innerHTML = `
    <section class="panel">
      <h2>学習記録</h2>
      <p>累計初回学習：<strong>${logs.reduce((n, l) => n + l.items_count, 0)}語</strong></p>
      <p>学習済み範囲の語数：<strong>${learned}語</strong></p>
      <p>習得済み語数：<strong>${mastered}語</strong></p>
      <p>期限超過の評価項目：<strong>${overdue}件</strong></p>
      <p>登録単語帳：${totalReviews.length}冊</p>
    </section>
    <section class="panel">
      <h3>最近の初回学習</h3>
      ${logs.slice(0, 30).map(l => {
        const b = books.find(x => x.id === l.book_id);
        return `<p>${esc(b?.name || "削除済み単語帳")}　
          ${l.range_start_no}〜${l.range_end_no}番　
          ${new Date(l.studied_at).toLocaleDateString("ja-JP")}</p>`;
      }).join("") || "<p>記録はまだありません。</p>"}
    </section>`;
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(console.error);
}
