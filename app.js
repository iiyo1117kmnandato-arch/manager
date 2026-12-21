(() => {
  "use strict";
  const cfg = window.APP_CONFIG;
  const { createClient } = window.supabase;
  const db = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const $ = id => document.getElementById(id);
  const today = () => localISO(new Date());
  let currentUser = null;
  let booksCache = [];
  let creatingAccount = false;

  function localISO(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
  function dateAdd(iso, days) { const [y, m, d] = iso.split("-").map(Number); const date = new Date(y, m - 1, d); date.setDate(date.getDate() + days); return localISO(date); }
  function dayDiff(from, to) { const [y1, m1, d1] = from.split("-").map(Number); const [y2, m2, d2] = to.split("-").map(Number); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000); }
  function escapeHTML(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function message(text, isAuth = false) { $(isAuth ? "authMessage" : "appMessage").textContent = text || ""; }

  function autoRangeSize(total, start, target) {
    if (!Number.isFinite(total) || total < 1 || !start || !target || target < start) return "";
    const days = Math.max(1, dayDiff(start, target) + 1);
    return Math.min(50, Math.max(10, Math.round((total / Math.max(1, Math.ceil(days * 0.65))) / 5) * 5));
  }
  // Practical expanding interval heuristic, not a literal mathematical forgetting-curve model.
  function autoIntervals(start, target) {
    const horizon = Math.max(0, dayDiff(start, target));
    if (!horizon) return [];
    const intervals = [];
    let elapsed = 0;
    for (const gap of [1, 3, 7, 14, 30]) {
      if (elapsed + gap > horizon) break;
      intervals.push(gap);
      elapsed += gap;
    }
    const remainder = horizon - elapsed;
    if (remainder > 0 && intervals.length < 5 && remainder > (intervals.at(-1) || 0)) intervals.push(remainder);
    if (!intervals.length) intervals.push(horizon);
    return intervals;
  }
  function updateRangeEstimate() {
    const total = Number($("totalWords").value), start = $("startDate").value, target = $("targetDate").value;
    const size = autoRangeSize(total, start, target); $("rangeSize").value = size;
    if (!size) { $("rangeHint").textContent = "総語数と日付を入力すると自動計算"; return; }
    const count = Math.ceil(total / size), studyDays = Math.max(1, Math.ceil(Math.max(1, dayDiff(start, target) + 1) * 0.65));
    $("rangeHint").textContent = `約${count}範囲。期限までの約65%（${studyDays}日）を新規学習日に使います。1日平均約${Math.ceil(count / studyDays)}範囲です。`;
  }

  async function loadBooks() {
    const { data, error } = await db.from("books").select("*, book_skills(*), study_ranges(*, range_skill_states(*), study_logs(*))").order("created_at", { ascending: false });
    if (error) throw error;
    booksCache = data || [];
    renderBooks(); renderToday(); renderForecast();
  }
  function activeRanges(book) { return (book?.study_ranges || []).filter(r => r.active).sort((a, b) => a.start_word - b.start_word); }
  function relationRows(value) {
    if (Array.isArray(value)) return value;
    return value && typeof value === "object" ? [value] : [];
  }
  function stateFor(range) { return relationRows(range?.range_skill_states)[0] || null; }
  function logDate(log) { return log.learned_on || log.reviewed_on || log.study_date || log.review_date || log.created_at || log.date || ""; }
  function logsFor(range) { return [...relationRows(range?.study_logs)].sort((a, b) => String(logDate(a)).localeCompare(String(logDate(b)))); }
  function learned(range) { const s = stateFor(range); return logsFor(range).length > 0 || !!s?.due_date || !!s?.mastered || Number(s?.stage || 0) > 0; }
  function wordsIn(range) { return Math.max(0, Number(range.end_word) - Number(range.start_word) + 1); }
  function isMastered(range) { return !!stateFor(range)?.mastered; }
  function rangeHistory(range) {
    const logs = logsFor(range);
    return logs.length ? logs.map(log => `${escapeHTML(logDate(log) ? String(logDate(log)).slice(0, 10) : "日付不明")}（${escapeHTML(log.result || log.review_result || log.status || "学習")}）`).join("、") : "学習履歴なし";
  }

  // Each book gets its own date->load map; ranges stay in word-number order and are assigned in contiguous groups.
  function forecast(book) {
    const start = today(), end = book.target_date, ranges = activeRanges(book), plan = new Map();
    const rowFor = date => { if (!plan.has(date)) plan.set(date, { newWords: 0, reviewWords: 0, newRanges: [], reviewRanges: [] }); return plan.get(date); };
    const addReview = (range, date) => {
      const scheduledDate = date < start ? start : date;
      if (scheduledDate > end) return;
      const row = rowFor(scheduledDate);
      row.reviewWords += wordsIn(range);
      row.reviewRanges.push(range);
    };

    for (const range of ranges) {
      const state = stateFor(range);
      if (!learned(range) || !state?.due_date) continue;
      const gaps = Array.isArray(state.interval_days) && state.interval_days.length ? state.interval_days : autoIntervals(book.start_date, end);
      if (!gaps.length) continue;
      let due = state.due_date, stage = Math.min(Math.max(0, Number(state.stage) || 0) + 1, gaps.length - 1), guard = 0;
      while (due <= end && guard++ < 500) {
        addReview(range, due);
        due = dateAdd(due, Math.max(1, Number(gaps[stage]) || 1));
        stage = Math.min(stage + 1, gaps.length - 1);
      }
    }

    const newRanges = ranges.filter(r => !learned(r));
    const firstDate = start > book.start_date ? start : book.start_date;
    const remaining = end >= firstDate ? dayDiff(firstDate, end) + 1 : 0;
    const learningDays = remaining ? Math.max(1, Math.min(remaining, Math.ceil(remaining * 0.65))) : 0;
    const dates = Array.from({ length: learningDays }, (_, i) => dateAdd(firstDate, i));
    newRanges.forEach((range, index) => {
      if (!dates.length) { range._plannedDate = null; return; }
      // This mapping is monotonic: a day can only receive a consecutive block of ranges.
      const dateIndex = Math.min(dates.length - 1, Math.floor(index * dates.length / newRanges.length));
      const learnDate = dates[dateIndex], row = rowFor(learnDate);
      row.newWords += wordsIn(range); row.newRanges.push(range); range._plannedDate = learnDate;
      // Simulate each review from the range's own learning date through the deadline.
      let due = learnDate;
      for (const gap of autoIntervals(learnDate, end)) { due = dateAdd(due, gap); addReview(range, due); }
    });
    return { plan, unplanned: newRanges.filter(r => !r._plannedDate) };
  }

  function renderToday() {
    const date = today(), newList = [], reviewList = []; let overdue = 0, total = 0, done = 0;
    for (const book of booksCache) {
      forecast(book);
      for (const range of activeRanges(book)) {
        total += wordsIn(range); if (learned(range)) done += wordsIn(range);
        if (!learned(range) && range._plannedDate === date) newList.push({ book, range });
        const state = stateFor(range);
        if (learned(range) && state?.due_date && state.due_date <= date) { reviewList.push({ book, range, state }); if (state.due_date < date) overdue++; }
      }
    }
    const newWords = newList.reduce((sum, item) => sum + wordsIn(item.range), 0);
    const reviewWords = reviewList.reduce((sum, item) => sum + wordsIn(item.range), 0);
    const progress = total ? Math.round(done * 100 / total) : 0;
    $("todaySummary").innerHTML = `<div class="stat"><span>新規学習</span><strong>${newWords}語</strong></div><div class="stat"><span>復習</span><strong>${reviewWords}語</strong></div><div class="stat"><span>期限超過</span><strong>${overdue}範囲</strong></div><div class="stat"><span>全体進捗</span><strong>${progress}%</strong></div>`;
    $("todayNew").innerHTML = `<h3>今日の新規学習範囲</h3>` + (newList.length ? newList.map(({ book, range }) => `<div class="range-card"><div class="range-row"><span>${escapeHTML(book.name)}：${range.start_word}–${range.end_word}（${wordsIn(range)}語）</span><div class="range-actions"><button data-action="learn" data-id="${range.id}">学習済みにする</button></div></div></div>`).join("") : `<p class="muted">今日の新規学習範囲はありません。</p>`);
    $("todayReviews").innerHTML = `<h3>今日の復習範囲</h3>` + (reviewList.length ? reviewList.map(({ book, range, state }) => `<div class="range-card"><div class="range-row"><span>${escapeHTML(book.name)}：${range.start_word}–${range.end_word}<small class="${state.due_date < date ? "overdue" : "muted"}">${state.due_date < date ? `期限超過：${state.due_date}` : `期限：${state.due_date}`}</small></span><div class="range-actions"><button data-action="review" data-result="solid" data-id="${range.id}">定着</button><button class="secondary" data-action="review" data-result="hesitated" data-id="${range.id}">迷った</button><button class="secondary" data-action="review" data-result="forgot" data-id="${range.id}">忘れた</button></div></div></div>`).join("") : `<p class="muted">今日の復習範囲はありません。</p>`);
  }

  // Deliberately render one independent table per book. Never merge books' word counts on the same date.
  function renderForecast() {
    const host = $("forecast");
    if (!booksCache.length) { host.innerHTML = `<p class="muted">単語帳を登録すると単語帳ごとの日別計画を表示します。</p>`; return; }
    host.innerHTML = booksCache.map(book => {
      const ranges = activeRanges(book);
      const { plan, unplanned } = forecast(book);
      const dates = [];
      for (let date = today(); date <= book.target_date; date = dateAdd(date, 1)) dates.push(date);
      const maxLoad = dates.reduce((max, date) => {
        const row = plan.get(date) || { newWords: 0, reviewWords: 0 };
        return Math.max(max, row.newWords + row.reviewWords);
      }, 0);
      const remainingRanges = ranges.filter(range => !learned(range)).length;
      const remainingWords = ranges.filter(range => !learned(range)).reduce((sum, range) => sum + wordsIn(range), 0);
      const planStart = today() > book.start_date ? today() : book.start_date;
      const planDays = book.target_date >= planStart ? dayDiff(planStart, book.target_date) + 1 : 0;
      const learningDays = planDays ? Math.max(1, Math.min(planDays, Math.ceil(planDays * 0.65))) : 0;
      const dailyNewRanges = learningDays ? Math.ceil(remainingRanges / learningDays) : remainingRanges;
      const status = unplanned.length
        ? `${unplanned.length}範囲（${remainingWords}語）を目標日までに配置できません。`
        : remainingRanges
          ? `計画上は期限までに完了可能：残り${remainingRanges}範囲（${remainingWords}語）、新規学習日は約${learningDays}日、最大${dailyNewRanges}範囲/日。最大負担 ${maxLoad}語/日。`
          : `新規学習は完了しています。復習予定を目標日まで表示しています（最大負担 ${maxLoad}語/日）。`;
      const rows = dates.map(date => {
        const row = plan.get(date) || { newWords: 0, reviewWords: 0 };
        return `<tr><th>${escapeHTML(date)}</th><td>${row.newWords}語${row.newRanges?.length ? `<small>${row.newRanges.length}範囲</small>` : ""}</td><td>${row.reviewWords}語${row.reviewRanges?.length ? `<small>${row.reviewRanges.length}範囲</small>` : ""}</td><td>${row.newWords + row.reviewWords}語</td></tr>`;
      }).join("");
      return `<section class="book-forecast"><h3>${escapeHTML(book.name)}</h3><p class="hint">${status}</p><div class="table-scroll"><table><thead><tr><th>日付</th><th>新規</th><th>復習</th><th>合計</th></tr></thead><tbody>${rows || `<tr><td colspan="4">表示期間なし</td></tr>`}</tbody></table></div></section>`;
    }).join("");
  }

  function renderBooks() {
    const host = $("books");
    if (!booksCache.length) { host.innerHTML = `<p class="muted">登録済みの単語帳はありません。</p>`; return; }
    host.innerHTML = booksCache.map(book => {
      const ranges = activeRanges(book), completed = ranges.filter(learned).reduce((sum, r) => sum + wordsIn(r), 0);
      const percent = book.total_words ? Math.min(100, Math.round(completed * 100 / book.total_words)) : 0;
      const mastered = ranges.filter(isMastered).length;
      const details = ranges.map(range => {
        const state = stateFor(range), status = isMastered(range) ? "定着" : learned(range) ? "学習済み" : "未学習";
        return `<details class="range-detail"><summary>${range.start_word}–${range.end_word}（${wordsIn(range)}語）・${status}</summary><div class="range-meta">次回復習：${escapeHTML(state?.due_date || "未設定")} ・ 復習段階 ${Number(state?.stage || 0)}<br><span class="muted">履歴：${rangeHistory(range)}</span></div></details>`;
      }).join("");
      return `<article class="book-card"><div class="book-head"><div><strong>${escapeHTML(book.name)}</strong><div class="muted">${escapeHTML(book.start_date)} → ${escapeHTML(book.target_date)} ・ 総語数 ${book.total_words} ・ 1範囲 ${book.range_size}語</div></div><span>${percent}%</span></div><div class="progress-track" role="progressbar" aria-label="${escapeHTML(book.name)}の学習進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${percent}%"></div></div><div class="muted">学習済み ${completed} / ${book.total_words}語 ・ 定着 ${mastered}範囲 / 有効範囲 ${ranges.length}</div><details class="range-list-details"><summary>範囲ごとの状態・学習履歴</summary><div class="range-list">${details}</div></details><div class="book-tools"><button class="secondary" data-action="split" data-book="${book.id}">範囲を分割</button><button class="secondary" data-action="merge" data-book="${book.id}">隣接範囲を統合</button></div></article>`;
    }).join("");
  }

  async function createBook(event) {
    event.preventDefault(); message("");
    const name = $("bookName").value.trim(), start = $("startDate").value, target = $("targetDate").value;
    const total = Number($("totalWords").value), size = Number($("rangeSize").value);
    if (!name) return message("単語帳名を入力してください。");
    if (target < start) return message("目標完了日は開始日以降にしてください。");
    if (!size || total < 1) return message("総語数と日付を入力してください。");
    const { data: book, error: bookError } = await db.from("books").insert({ user_id: currentUser.id, name, start_date: start, target_date: target, total_words: total, range_size: size }).select().single();
    if (bookError) return message(bookError.message);
    const { data: skill, error: skillError } = await db.from("book_skills").insert({ book_id: book.id, name: "Mastery Check" }).select().single();
    if (skillError) return message(skillError.message);
    const ranges = [];
    for (let first = 1; first <= total; first += size) ranges.push({ book_id: book.id, start_word: first, end_word: Math.min(total, first + size - 1) });
    const { data: inserted, error: rangeError } = await db.from("study_ranges").insert(ranges).select();
    if (rangeError) return message(rangeError.message);
    const intervals = autoIntervals(start, target);
    const states = inserted.map(range => ({ range_id: range.id, skill_id: skill.id, stage: 0, due_date: null, mastered: false, interval_days: intervals }));
    const { error: stateError } = await db.from("range_skill_states").insert(states);
    if (stateError) return message(stateError.message);
    $("bookForm").reset(); updateRangeEstimate(); await loadBooks(); message("単語帳を登録しました。");
  }
  async function recordLearn(rangeId) {
    const book = booksCache.find(b => activeRanges(b).some(r => r.id === rangeId));
    const { error: learnError } = await db.rpc("record_initial_learning", { p_range_id: rangeId, p_learned_on: today() });
    if (learnError) throw learnError;
    if (book) {
      const intervals = autoIntervals(today(), book.target_date);
      const { error } = await db.from("range_skill_states").update({ stage: 0, due_date: dateAdd(today(), 1), mastered: false, interval_days: intervals }).eq("range_id", rangeId);
      if (error) throw error;
    }
    await loadBooks();
  }
  async function recordReview(rangeId, result) {
    const range = booksCache.flatMap(activeRanges).find(r => r.id === rangeId);
    const book = booksCache.find(b => activeRanges(b).some(r => r.id === rangeId));
    const old = stateFor(range);
    const { error } = await db.rpc("record_range_review", { p_range_id: rangeId, p_result: result, p_review_date: today() });
    if (error) throw error;
    if (old && book) {
      const gaps = Array.isArray(old.interval_days) && old.interval_days.length ? old.interval_days : autoIntervals(today(), book.target_date);
      const stage = result === "solid" ? Math.min((Number(old.stage) || 0) + 1, gaps.length - 1) : result === "forgot" ? 0 : Math.max(0, (Number(old.stage) || 0) - 1);
      const gap = result === "forgot" ? 1 : Math.max(1, Number(gaps[stage]) || 1);
      const { error: updateError } = await db.from("range_skill_states").update({ stage, due_date: dateAdd(today(), gap), mastered: result === "solid" && stage === gaps.length - 1, interval_days: gaps }).eq("range_id", rangeId);
      if (updateError) throw updateError;
    }
    await loadBooks();
  }
  async function splitRange(bookId) {
    const ranges = activeRanges(booksCache.find(b => b.id === bookId));
    const pick = Number(prompt(`分割する範囲の番号を入力してください。\n${ranges.map((r, i) => `${i + 1}: ${r.start_word}–${r.end_word}`).join("\n")}`));
    const range = ranges[pick - 1]; if (!range) return;
    const point = Number(prompt(`${range.start_word}〜${range.end_word - 1} のどこで分割しますか？（その語番号が左側の末尾になります）`));
    if (!Number.isInteger(point)) return;
    const { error } = await db.rpc("split_study_range", { p_range_id: range.id, p_split_after: point });
    if (error) throw error; await loadBooks();
  }
  async function mergeRanges(bookId) {
    const ranges = activeRanges(booksCache.find(b => b.id === bookId)), pairs = [];
    for (let i = 0; i < ranges.length - 1; i++) if (ranges[i].end_word + 1 === ranges[i + 1].start_word) pairs.push([ranges[i], ranges[i + 1]]);
    if (!pairs.length) return alert("統合できる隣接範囲がありません。");
    const pick = Number(prompt(`統合する隣接範囲の番号を入力してください。\n${pairs.map((p, i) => `${i + 1}: ${p[0].start_word}–${p[0].end_word} と ${p[1].start_word}–${p[1].end_word}`).join("\n")}`));
    const pair = pairs[pick - 1]; if (!pair) return;
    const { error } = await db.rpc("merge_study_ranges", { p_left_id: pair[0].id, p_right_id: pair[1].id });
    if (error) throw error; await loadBooks();
  }

  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const email = $("email").value.trim();
    const password = $("password").value;
    message(creatingAccount ? "アカウントを作成しています…" : "ログインしています…", true);
    if (creatingAccount) {
      const { data, error } = await db.auth.signUp({ email, password });
      if (error) return message(error.message, true);
      if (!data.session) {
        return message("登録できましたが、SupabaseでEmail確認が有効です。Authentication設定でEmail確認をOFFにしてからログインしてください。", true);
      }
      return message("アカウントを作成しました。", true);
    }
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error) return message(error.message, true);
    message("ログインしました。", true);
  });
  $("authModeToggle").addEventListener("click", () => {
    creatingAccount = !creatingAccount;
    $("authTitle").textContent = creatingAccount ? "新規アカウント作成" : "ログイン";
    $("loginSubmit").textContent = creatingAccount ? "アカウントを作成" : "ログイン";
    $("authModeToggle").textContent = creatingAccount ? "ログインに戻る" : "新規アカウントを作成";
    $("password").autocomplete = creatingAccount ? "new-password" : "current-password";
    message("", true);
  });
  $("passwordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const password = $("newPassword").value;
    if (password !== $("confirmPassword").value) {
      $("passwordMessage").textContent = "確認用パスワードが一致しません。";
      return;
    }
    const { error } = await db.auth.updateUser({ password });
    if (error) {
      $("passwordMessage").textContent = error.message;
      return;
    }
    $("passwordForm").reset();
    $("passwordMessage").textContent = "パスワードを保存しました。";
  });
  $("bookForm").addEventListener("submit", createBook);
  ["totalWords", "startDate", "targetDate"].forEach(id => $(id).addEventListener("input", updateRangeEstimate));
  $("signOut").addEventListener("click", async () => { await db.auth.signOut(); });
  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]"); if (!button) return;
    button.disabled = true;
    try {
      if (button.dataset.action === "learn") await recordLearn(button.dataset.id);
      if (button.dataset.action === "review") await recordReview(button.dataset.id, button.dataset.result);
      if (button.dataset.action === "split") await splitRange(button.dataset.book);
      if (button.dataset.action === "merge") await mergeRanges(button.dataset.book);
      message("");
    } catch (error) { message(error.message || "処理に失敗しました。"); button.disabled = false; }
  });
  async function refreshAuth() {
    const { data } = await db.auth.getSession(); currentUser = data.session?.user || null;
    $("authPanel").classList.toggle("hidden", !!currentUser); $("appPanel").classList.toggle("hidden", !currentUser); $("signOut").classList.toggle("hidden", !currentUser);
    if (currentUser) { try { await loadBooks(); } catch (error) { message(error.message); } }
  }
  db.auth.onAuthStateChange((_event, session) => { currentUser = session?.user || null; refreshAuth(); });
  $("startDate").value = today(); $("targetDate").value = dateAdd(today(), 60); updateRangeEstimate(); refreshAuth();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(console.error);
})();
