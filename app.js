import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (selector) => document.querySelector(selector);
const content = $("#app-content");

let user = null;
let books = [];
let skills = [];
let ranges = [];
let states = [];
let currentView = "home";
let toastTimer;

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));
const words = r => r.end_no - r.start_no + 1;
const rangeLabel = r => `${r.start_no}～${r.end_no}`;
const showToast = (message) => {
  const el = $("#toast");
  el.textContent = message;
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.style.display = "none", 2800);
};
const fail = (error) => {
  console.error(error);
  showToast(error?.message || "処理に失敗しました");
};

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#email-input").value.trim();
  const { error } = await db.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: location.href.split("#")[0] }
  });
  $("#login-message").textContent = error ? error.message : "ログインリンクをメールで確認してください。";
});

$("#logout-button").addEventListener("click", async () => {
  const { error } = await db.auth.signOut();
  if (error) fail(error);
});

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    currentView = button.dataset.view;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b === button));
    render();
  });
});

db.auth.onAuthStateChange((_event, session) => {
  user = session?.user ?? null;
  updateAuthUI();
  if (user) refresh().catch(fail);
});

async function init() {
  const { data, error } = await db.auth.getSession();
  if (error) fail(error);
  user = data.session?.user ?? null;
  updateAuthUI();
  if (user) await refresh();
}
function updateAuthUI() {
  $("#login-panel").classList.toggle("hidden", !!user);
  $("#app-panel").classList.toggle("hidden", !user);
  $("#logout-button").classList.toggle("hidden", !user);
  $("#user-label").textContent = user?.email || "";
}
async function refresh() {
  const [b, s, r, st] = await Promise.all([
    db.from("books").select("*").order("created_at"),
    db.from("book_skills").select("*").order("position"),
    db.from("study_ranges").select("*").eq("active", true).order("start_no"),
    db.from("range_skill_states").select("*")
  ]);
  for (const q of [b, s, r, st]) if (q.error) throw q.error;
  books = b.data; skills = s.data; ranges = r.data; states = st.data;
  render();
}

function bookSkills(bookId) { return skills.filter(s => s.book_id === bookId); }
function bookRanges(bookId) { return ranges.filter(r => r.book_id === bookId); }
function stateFor(rangeId, skillId) {
  return states.find(s => s.range_id === rangeId && s.skill_id === skillId);
}
function isLearned(range) { return !!range.learned_at; }
function stateDue(s) { return s?.due_date && s.due_date <= today() && !s.mastered; }
function rangeHasDue(range) {
  return bookSkills(range.book_id).some(skill => stateDue(stateFor(range.id, skill.id)));
}
function dueSkills(range) {
  return bookSkills(range.book_id).filter(skill => stateDue(stateFor(range.id, skill.id)));
}

function planForBook(book) {
  const activeRanges = bookRanges(book.id);
  const totalWords = Number(book.total_words);
  const learnedWords = activeRanges.filter(isLearned).reduce((n, r) => n + words(r), 0);
  const remaining = Math.max(0, totalWords - learnedWords);
  const dueToday = activeRanges.filter(r => rangeHasDue(r))
    .reduce((n, r) => n + words(r), 0);

  const start = today();
  const end = book.target_date < start ? start : book.target_date;
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);

  // 既存の復習予定を日別に置く。
  const load = Object.fromEntries(days.map(d => [d, 0]));
  const intervals = book.review_intervals || [1, 2, 4, 7, 7];
  for (const r of activeRanges.filter(isLearned)) {
    for (const skill of bookSkills(book.id)) {
      const s = stateFor(r.id, skill.id);
      if (s && !s.mastered && s.due_date && load[s.due_date] !== undefined) {
        load[s.due_date] += words(r);
      }
    }
  }

  // 未学習範囲を、将来の復習分も含む負荷が最も低い日へ配置する。
  const unlearned = activeRanges.filter(r => !isLearned(r));
  const assignments = {};
  for (const r of unlearned) {
    let bestDay = days[0] || start;
    let bestScore = Infinity;
    for (const day of days) {
      const future = Object.fromEntries(days.map(d => [d, load[d]]));
      future[day] += words(r);
      for (const interval of intervals) {
        const due = addDays(day, Number(interval));
        if (future[due] !== undefined) {
          future[due] += words(r) * Math.max(1, bookSkills(book.id).length);
        }
      }
      const score = Math.max(...Object.values(future), 0) + load[day] * 0.01;
      if (score < bestScore) { bestScore = score; bestDay = day; }
    }
    assignments[bestDay] = (assignments[bestDay] || 0) + words(r);
    load[bestDay] += words(r);
    for (const interval of intervals) {
      const due = addDays(bestDay, Number(interval));
      if (load[due] !== undefined) load[due] += words(r) * Math.max(1, bookSkills(book.id).length);
    }
  }

  const remainingDays = Math.max(1, days.length);
  const plannedToday = assignments[start] || 0;
  const averageNew = remaining ? Math.ceil(remaining / remainingDays) : 0;
  const deadlineMiss = book.target_date < start || remaining > 0 && assignmentsTotal(assignments) < remaining;
  return { learnedWords, remaining, dueToday, plannedToday, averageNew, deadlineMiss, assignments };
}
function assignmentsTotal(a) {
  return Object.values(a).reduce((x, y) => x + y, 0);
}
function progressPct(book) {
  const p = planForBook(book);
  return Math.min(100, Math.round(p.learnedWords / Number(book.total_words) * 100));
}

function render() {
  if (!user) return;
  if (currentView === "home") renderHome();
  else if (currentView === "books") renderBooks();
  else renderToday();
}

function renderHome() {
  const plans = books.map(book => ({ book, plan: planForBook(book) }));
  const newTotal = plans.reduce((n, x) => n + x.plan.plannedToday, 0);
  const reviewTotal = plans.reduce((n, x) => n + x.plan.dueToday, 0);
  const overdue = ranges.filter(r => r.book_id && rangeHasDue(r));
  content.innerHTML = `
    <section class="grid">
      <div class="card"><span class="muted">今日の新規学習予定</span><h2>${newTotal}語</h2></div>
      <div class="card"><span class="muted">今日の復習対象</span><h2>${reviewTotal}語</h2></div>
      <div class="card"><span class="muted">復習期限の範囲</span><h2>${overdue.length}範囲</h2></div>
    </section>
    <section class="panel">
      <h2>単語帳の進捗</h2>
      ${plans.length ? plans.map(({book, plan}) => `
        <article class="card">
          <h3>${esc(book.name)}</h3>
          <div class="muted">${plan.learnedWords} / ${book.total_words}語 ・ 目標 ${esc(book.target_date)}</div>
          <div class="progress"><span style="width:${progressPct(book)}%"></span></div>
          <div>進捗 ${progressPct(book)}% ・ 今日の新規 ${plan.plannedToday}語 ・ 復習 ${plan.dueToday}語</div>
          <div class="muted">残り ${Math.max(0, Math.ceil((new Date(book.target_date + "T12:00:00") - new Date(today() + "T12:00:00")) / 86400000))}日</div>
          ${plan.deadlineMiss ? `<p class="badge overdue">目標日を過ぎているか、計画上の負荷を確認してください</p>` : ""}
        </article>`).join("") : `<p>まず単語帳を登録してください。</p>`}
      ${renderCreateForm()}
    </section>`;
  bindCreateForm();
}

function renderCreateForm() {
  return `
    <details class="card">
      <summary>単語帳を追加</summary>
      <form id="create-book-form" class="grid">
        <label>単語帳名<input name="name" required placeholder="例：英単語帳"></label>
        <label>開始日<input name="start_date" type="date" value="${today()}" required></label>
        <label>目標日<input name="target_date" type="date" value="${addDays(today(), 30)}" required></label>
        <label>総語数<input name="total_words" type="number" min="1" value="2000" required></label>
        <label>範囲あたりの語数<input name="range_size" type="number" min="1" value="100" required></label>
        <label>評価項目（カンマ区切り）
          <input name="skills" value="英語→日本語,日本語→英語,スペル" required>
        </label>
        <label>復習間隔（日・カンマ区切り）
          <input name="intervals" value="1,2,4,7,7" required>
        </label>
        <button type="submit">登録する</button>
      </form>
    </details>`;
}

function bindCreateForm() {
  const form = $("#create-book-form");
  if (!form) return;
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(form);
    const total = Number(fd.get("total_words"));
    const size = Number(fd.get("range_size"));
    const skillNames = String(fd.get("skills")).split(",").map(x => x.trim()).filter(Boolean);
    const intervals = String(fd.get("intervals")).split(",").map(Number);
    if (!skillNames.length || intervals.some(n => !Number.isInteger(n) || n < 1)) {
      return showToast("評価項目と復習間隔を確認してください");
    }
    try {
      const { data: book, error } = await db.from("books").insert({
        user_id: user.id, name: fd.get("name"), start_date: fd.get("start_date"),
        target_date: fd.get("target_date"), total_words: total,
        range_size: size, review_intervals: intervals
      }).select().single();
      if (error) throw error;

      const skillRows = skillNames.map((name, position) => ({
        user_id: user.id, book_id: book.id, name, position
      }));
      const { data: newSkills, error: skillError } = await db.from("book_skills")
        .insert(skillRows).select();
      if (skillError) throw skillError;

      const rangeRows = [];
      for (let start = 1; start <= total; start += size) {
        rangeRows.push({
          user_id: user.id, book_id: book.id, start_no: start,
          end_no: Math.min(total, start + size - 1)
        });
      }
      const { data: newRanges, error: rangeError } = await db.from("study_ranges")
        .insert(rangeRows).select();
      if (rangeError) throw rangeError;

      const stateRows = newRanges.flatMap(r => newSkills.map(s => ({
        user_id: user.id, book_id: book.id, range_id: r.id, skill_id: s.id
      })));
      const { error: stateError } = await db.from("range_skill_states").insert(stateRows);
      if (stateError) throw stateError;

      showToast("単語帳を登録しました");
      await refresh();
    } catch (error) { fail(error); }
  });
}

function renderBooks() {
  content.innerHTML = `
    ${renderCreateForm()}
    ${books.map(book => {
      const list = bookRanges(book.id);
      const p = planForBook(book);
      return `<section class="panel">
        <h2>${esc(book.name)}</h2>
        <div class="muted">${book.total_words}語・範囲 ${book.range_size}語・目標 ${esc(book.target_date)}</div>
        <div class="progress"><span style="width:${progressPct(book)}%"></span></div>
        <p>${p.learnedWords}語学習済み / ${book.total_words}語 ・ ${progressPct(book)}%</p>
        <details class="card">
          <summary>設定を編集</summary>
          <form class="edit-book-form grid" data-id="${book.id}">
            <label>名称<input name="name" value="${esc(book.name)}" required></label>
            <label>開始日<input name="start_date" type="date" value="${esc(book.start_date)}" required></label>
            <label>目標日<input name="target_date" type="date" value="${esc(book.target_date)}" required></label>
            <label>総語数<input name="total_words" type="number" min="1" value="${book.total_words}" required></label>
            <label>範囲サイズ（設定値）<input name="range_size" type="number" min="1" value="${book.range_size}" required></label>
            <label>復習間隔<input name="intervals" value="${book.review_intervals.join(",")}" required></label>
            <button type="submit">設定を保存</button>
          </form>
          <button class="danger small delete-book" data-id="${book.id}">この単語帳を削除</button>
        </details>
        <h3>範囲</h3>
        <div class="list">${list.map(r => renderRangeCard(r)).join("")}</div>
      </section>`;
    }).join("")}
    ${books.length ? "" : "<p>単語帳はまだありません。</p>"}`;
  bindCreateForm();
  bindBookActions();
  bindRangeActions();
}

function renderRangeCard(r) {
  const book = books.find(b => b.id === r.book_id);
  const statesForRange = bookSkills(r.book_id).map(skill => {
    const s = stateFor(r.id, skill.id);
    return `${esc(skill.name)}: ${s?.mastered ? "習得済み" : s?.due_date ? `次回 ${esc(s.due_date)}` : "未学習"}`;
  });
  const due = rangeHasDue(r);
  return `<article class="card range-card">
    <div class="row">
      <span class="range-title">${esc(book?.name)} / ${rangeLabel(r)}（${words(r)}語）</span>
      ${due ? `<span class="badge overdue">復習期限</span>` : ""}
      ${isLearned(r) ? `<span class="badge">学習済み</span>` : `<span class="badge">未学習</span>`}
    </div>
    <div class="muted">${statesForRange.join(" ・ ")}</div>
    <div class="actions">
      ${!isLearned(r) ? `<button class="small learn-range" data-id="${r.id}">初回学習を記録</button>` : ""}
      <button class="secondary small split-range" data-id="${r.id}">分割</button>
      <button class="secondary small merge-range" data-id="${r.id}">隣の範囲と統合</button>
    </div>
  </article>`;
}

function bindBookActions() {
  document.querySelectorAll(".edit-book-form").forEach(form => {
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const fd = new FormData(form);
      const intervals = String(fd.get("intervals")).split(",").map(Number);
      if (intervals.some(n => !Number.isInteger(n) || n < 1)) {
        return showToast("復習間隔を確認してください");
      }
      const id = form.dataset.id;
      const { error } = await db.from("books").update({
        name: fd.get("name"), start_date: fd.get("start_date"),
        target_date: fd.get("target_date"), total_words: Number(fd.get("total_words")),
        range_size: Number(fd.get("range_size")), review_intervals: intervals
      }).eq("id", id);
      if (error) return fail(error);
      showToast("設定を保存しました。範囲の再構成は分割・統合で行ってください。");
      await refresh();
    });
  });

  document.querySelectorAll(".delete-book").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("この単語帳と関連する学習記録を削除しますか？")) return;
      const { error } = await db.from("books").delete().eq("id", button.dataset.id);
      if (error) return fail(error);
      await refresh();
    });
  });
}

function bindRangeActions() {
  document.querySelectorAll(".learn-range").forEach(button => {
    button.addEventListener("click", async () => {
      const r = ranges.find(x => x.id === button.dataset.id);
      const book = books.find(x => x.id === r.book_id);
      try {
        const { error: logError } = await db.from("study_logs").insert({
          user_id: user.id, book_id: book.id, range_id: r.id,
          studied_at: today(), word_count: words(r)
        });
        if (logError) throw logError;
        const firstDue = addDays(today(), Number(book.review_intervals[0] || 1));
        const { error: rangeError } = await db.from("study_ranges")
          .update({ learned_at: today() }).eq("id", r.id);
        if (rangeError) throw rangeError;
        const { error: stateError } = await db.from("range_skill_states")
          .update({ stage: 0, due_date: firstDue, mastered: false, updated_at: new Date().toISOString() })
          .eq("range_id", r.id);
        if (stateError) throw stateError;
        await refresh();
      } catch (error) { fail(error); }
    });
  });

  document.querySelectorAll(".split-range").forEach(button => {
    button.addEventListener("click", async () => {
      const r = ranges.find(x => x.id === button.dataset.id);
      const splitAfter = Number(prompt(`${rangeLabel(r)} のどこで分割しますか？\n左側の終了番号を入力してください。`));
      if (!Number.isInteger(splitAfter)) return;
      const { error } = await db.rpc("split_study_range", {
        p_range_id: r.id, p_split_after: splitAfter
      });
      if (error) return fail(error);
      await refresh();
    });
  });

  document.querySelectorAll(".merge-range").forEach(button => {
    button.addEventListener("click", async () => {
      const r = ranges.find(x => x.id === button.dataset.id);
      const adjacent = ranges.find(x => x.book_id === r.book_id &&
        (x.end_no + 1 === r.start_no || r.end_no + 1 === x.start_no));
      if (!adjacent) return showToast("隣接する範囲がありません");
      if (!confirm(`${rangeLabel(r)} と ${rangeLabel(adjacent)} を統合しますか？`)) return;
      const { error } = await db.rpc("merge_study_ranges", {
        p_range_a: r.id, p_range_b: adjacent.id
      });
      if (error) return fail(error);
      await refresh();
    });
  });
}

function renderToday() {
  const tasks = ranges.filter(r => !isLearned(r) || rangeHasDue(r));
  content.innerHTML = `
    <section class="panel">
      <h2>今日の学習</h2>
      <p class="muted">${today()} ・ 初回学習または復習期限の範囲を表示しています。</p>
      ${tasks.length ? `<div class="list">${tasks.map(r => renderTodayCard(r)).join("")}</div>` : "<p>今日の対象範囲はありません。</p>"}
    </section>`;
  bindRangeActions();
  bindReviews();
}

function renderTodayCard(r) {
  const book = books.find(b => b.id === r.book_id);
  if (!isLearned(r)) {
    return `<article class="card">
      <h3>${esc(book.name)} / ${rangeLabel(r)}（${words(r)}語）</h3>
      <p class="muted">新規学習予定</p>
      <button class="learn-range" data-id="${r.id}">初回学習を記録</button>
    </article>`;
  }
  const due = dueSkills(r);
  if (!due.length) return "";
  return `<article class="card">
    <h3>${esc(book.name)} / ${rangeLabel(r)}（${words(r)}語）</h3>
    <p class="badge overdue">復習対象：${due.map(s => esc(s.name)).join("、")}</p>
    ${due.map(skill => `
      <label class="skill-row">
        <span>${esc(skill.name)}</span>
        <select data-range="${r.id}" data-skill="${skill.id}" class="review-result">
          <option value="solid">完全に覚えていた</option>
          <option value="hesitated">少し迷った</option>
          <option value="forgot">思い出せなかった</option>
        </select>
      </label>`).join("")}
    <button class="review-submit" data-id="${r.id}">復習結果を保存</button>
  </article>`;
}

function bindReviews() {
  document.querySelectorAll(".review-submit").forEach(button => {
    button.addEventListener("click", async () => {
      const range = ranges.find(r => r.id === button.dataset.id);
      const book = books.find(b => b.id === range.book_id);
      const selects = [...document.querySelectorAll(`.review-result[data-range="${range.id}"]`)];
      try {
        for (const select of selects) {
          const skillId = select.dataset.skill;
          const state = stateFor(range.id, skillId);
          if (!state) continue;
          const result = select.value;
          const intervals = book.review_intervals.map(Number);
          let stage = state.stage;
          let due = null;
          let mastered = false;

          if (result === "solid") {
            stage += 1;
            if (stage >= intervals.length) {
              mastered = true;
            } else {
              due = addDays(today(), intervals[stage]);
            }
          } else if (result === "hesitated") {
            const interval = intervals[Math.min(stage, intervals.length - 1)] || 1;
            due = addDays(today(), Math.max(1, Math.floor(interval / 2)));
          } else {
            stage = 0;
            due = addDays(today(), 1);
          }

          const { error: eventError } = await db.from("review_events").insert({
            user_id: user.id, book_id: book.id, range_id: range.id,
            skill_id: skillId, result, reviewed_at: today(),
            stage_before: state.stage, stage_after: stage, due_next: due
          });
          if (eventError) throw eventError;

          const { error: stateError } = await db.from("range_skill_states")
            .update({
              stage, due_date: due, mastered, last_result: result,
              updated_at: new Date().toISOString()
            })
            .eq("id", state.id);
          if (stateError) throw stateError;
        }
        showToast("復習結果を保存しました");
        await refresh();
      } catch (error) { fail(error); }
    });
  });
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  });
}

init().catch(fail);
