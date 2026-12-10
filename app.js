(() => {
  "use strict";
  const cfg = window.APP_CONFIG;
  const { createClient } = window.supabase;
  const db = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const $ = id => document.getElementById(id);
  const today = () => localISO(new Date());
  let currentUser = null;
  let booksCache = [];

  function localISO(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }
  function dateAdd(iso, days) {
    const [y, m, d] = iso.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    date.setDate(date.getDate() + days);
    return localISO(date);
  }
  function dayDiff(from, to) {
    const [y1, m1, d1] = from.split("-").map(Number);
    const [y2, m2, d2] = to.split("-").map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
  }
  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function message(text, isAuth = false) { $(isAuth ? "authMessage" : "appMessage").textContent = text || ""; }

  // 期限までの日数の約65%を新規学習日に割り当て、範囲サイズは5語単位の10〜50語。
  function autoRangeSize(totalWords, start, target) {
    if (!Number.isFinite(totalWords) || totalWords < 1 || !start || !target || target < start) return "";
    const inclusiveDays = Math.max(1, dayDiff(start, target) + 1);
    const newStudyDays = Math.max(1, Math.ceil(inclusiveDays * 0.65));
    const roundedToFive = Math.round((totalWords / newStudyDays) / 5) * 5;
    return Math.min(50, Math.max(10, roundedToFive));
  }

  // 開始日〜目標日を最大5段階に分け、1回ごとに間隔が広がる実用スケジュール。
  function autoIntervals(start, target) {
    const days = Math.max(1, dayDiff(start, target));
    const count = Math.min(5, Math.max(1, Math.floor(days / 7)));
    const weights = Array.from({ length: count }, (_, i) => 2 ** i);
    const weightSum = weights.reduce((sum, value) => sum + value, 0);
    let previous = 0;
    return weights.map((weight, i) => {
      const cumulative = Math.round(days * weights.slice(0, i + 1).reduce((sum, value) => sum + value, 0) / weightSum);
      const interval = Math.max(1, cumulative - previous);
      previous = cumulative;
      return interval;
    });
  }
  function updateRangeEstimate() {
    const total = Number($("totalWords").value), start = $("startDate").value, target = $("targetDate").value;
    const size = autoRangeSize(total, start, target);
    $("rangeSize").value = size;
    if (!size) { $("rangeHint").textContent = "総語数と日付を入力すると自動計算します。"; return; }
    const ranges = Math.ceil(total / size);
    const days = Math.max(1, dayDiff(start, target) + 1);
    const studyDays = Math.max(1, Math.ceil(days * 0.65));
    const dailyRanges = Math.ceil(ranges / studyDays);
    $("rangeHint").textContent = `約${ranges}範囲。期限までの約65%（${studyDays}日）を新規学習日に使います。1日あたり平均約${dailyRanges}範囲を想定。最後の範囲は残り語数です。`;
  }

  async function loadBooks() {
    const { data, error } = await db.from("books")
      .select("*, book_skills(*), study_ranges(*, range_skill_states(*), study_logs(*))")
      .order("created_at", { ascending: false });
    if (error) throw error;
    booksCache = data || [];
    renderBooks(); renderToday(); renderForecast();
  }
  function activeRanges(book) {
    return (book?.study_ranges || []).filter(range => range.active).sort((a, b) => a.start_word - b.start_word);
  }
  function stateFor(range) { return (range?.range_skill_states || [])[0] || null; }
  function logDate(log) {
    return log.learned_on || log.reviewed_on || log.study_date || log.review_date || log.created_at || log.date || "";
  }
  function logsFor(range) {
    return [...(range.study_logs || [])].sort((a, b) => String(logDate(a)).localeCompare(String(logDate(b))));
  }
  function learned(range) {
    const state = stateFor(range);
    return logsFor(range).length > 0 || !!state?.due_date || !!state?.mastered || Number(state?.stage || 0) > 0;
  }
  function wordsIn(range) { return Math.max(0, Number(range.end_word) - Number(range.start_word) + 1); }
  function isMastered(range) { return !!stateFor(range)?.mastered; }
  function rangeHistory(range) {
    const logs = logsFor(range);
    if (!logs.length) return "学習履歴なし";
    return logs.map(log => {
      const result = log.result || log.review_result || log.status || "学習";
      return `${escapeHTML(logDate(log) ? String(logDate(log)).slice(0, 10) : "日付不明")}（${escapeHTML(result)}）`;
    }).join("、");
  }

  // 日単位で新規範囲と全ての予定復習を集計。未学習範囲は最終日にまとめず分散させる。
  function forecast(book) {
    const start = today(), end = book.target_date;
    const ranges = activeRanges(book);
    const plan = new Map();
    const rowFor = date => {
      if (!plan.has(date)) plan.set(date, { newWords: 0, reviewWords: 0, newRanges: [], reviewRanges: [] });
      return plan.get(date);
    };
    const addReview = (range, date) => {
      if (date < start || date > end) return;
      const row = rowFor(date); row.reviewWords += wordsIn(range); row.reviewRanges.push(range);
    };

    // 登録済み範囲の次回期限から、保存済みの復習間隔を使って期限まで投影。
    for (const range of ranges) {
      const state = stateFor(range);
      if (!learned(range) || !state?.due_date) continue;
      const gaps = Array.isArray(state.interval_days) && state.interval_days.length ? state.interval_days : autoIntervals(book.start_date, end);
      let due = state.due_date, stage = Math.max(0, Number(state.stage) || 0), guard = 0;
      while (due <= end && guard++ < 500) {
        addReview(range, due);
        due = dateAdd(due, Math.max(1, Number(gaps[Math.min(stage, gaps.length - 1)]) || 1));
        stage = Math.min(stage + 1, gaps.length - 1);
      }
    }

    const unlearned = ranges.filter(range => !learned(range));
    const firstDate = start > book.start_date ? start : book.start_date;
    const remaining = end >= firstDate ? dayDiff(firstDate, end) + 1 : 0;
    const learningDays = remaining ? Math.max(1, Math.min(remaining, Math.ceil(remaining * 0.65))) : 0;
    const dates = Array.from({ length: learningDays }, (_, i) => dateAdd(firstDate, i));
    const capacity = dates.length ? Math.ceil(unlearned.length / dates.length) : 0;
    const assigned = new Map(dates.map(date => [date, 0]));
    const defaultGaps = autoIntervals(book.start_date, end);

    for (const range of unlearned) {
      let chosen = null, bestScore = Infinity;
      for (let i = 0; i < dates.length; i++) {
        const date = dates[i];
        if (assigned.get(date) >= capacity) continue;
        const existing = plan.get(date);
        const size = wordsIn(range);
        // 同程度なら日付順。復習負担も加味しつつ新規語数を均等化。
        const score = ((existing?.newWords || 0) + size) ** 2
          + 0.25 * (((existing?.reviewWords || 0) + size) ** 2) + i * 0.001;
        if (score < bestScore) { bestScore = score; chosen = date; }
      }
      if (!chosen) { range._plannedDate = null; continue; }
      const row = rowFor(chosen); row.newWords += wordsIn(range); row.newRanges.push(range);
      assigned.set(chosen, assigned.get(chosen) + 1);
      range._plannedDate = chosen;
      // 新規学習後は段階的な間隔で復習。復習結果による調整は記録時に反映。
      const stored = stateFor(range)?.interval_days;
      const gaps = Array.isArray(stored) && stored.length ? stored : defaultGaps;
      let due = chosen;
      for (const gap of gaps) { due = dateAdd(due, Math.max(1, Number(gap) || 1)); addReview(range, due); }
    }
    return { plan, unplanned: unlearned.filter(range => !range._plannedDate), learningDays };
  }

  function renderToday() {
    const date = today(), plannedNew = [], dueReviews = [];
    let overdue = 0, total = 0, done = 0;
    for (const book of booksCache) {
      forecast(book);
      for (const range of activeRanges(book)) {
        total += wordsIn(range); if (learned(range)) done += wordsIn(range);
        if (!learned(range) && range._plannedDate === date) plannedNew.push({ book, range });
        const state = stateFor(range);
        if (learned(range) && state?.due_date && state.due_date <= date) {
          dueReviews.push({ book, range, state }); if (state.due_date < date) overdue++;
        }
      }
    }
    const newWords = plannedNew.reduce((sum, item) => sum + wordsIn(item.range), 0);
    const reviewWords = dueReviews.reduce((sum, item) => sum + wordsIn(item.range), 0);
    const progress = total ? Math.round(done * 100 / total) : 0;
    $("todaySummary").innerHTML = `<div class="stat"><span>新規学習</span><strong>${newWords}語</strong></div><div class="stat"><span>復習</span><strong>${reviewWords}語</strong></div><div class="stat"><span>期限超過</span><strong>${overdue}範囲</strong></div><div class="stat"><span>全体進捗</span><strong>${progress}%</strong></div>`;
    $("todayNew").innerHTML = `<h3>今日の新規学習範囲</h3>` + (plannedNew.length ? plannedNew.map(({ book, range }) => `<div class="range-card"><div class="range-row"><span>${escapeHTML(book.name)}：${range.start_word}–${range.end_word}（${wordsIn(range)}語）</span><button data-action="learn" data-id="${range.id}">学習済みにする</button></div></div>`).join("") : `<p class="muted">今日の新規学習範囲はありません。</p>`);
    $("todayReviews").innerHTML = `<h3>今日の復習範囲</h3>` + (dueReviews.length ? dueReviews.map(({ book, range, state }) => `<div class="range-card"><div class="range-row"><span>${escapeHTML(book.name)}：${range.start_word}–${range.end_word}<small class="${state.due_date < date ? "overdue" : "muted"}">${state.due_date < date ? `期限超過：${state.due_date}` : `期限：${state.due_date}`}</small></span><div class="range-actions"><button data-action="review" data-result="solid" data-id="${range.id}">定着</button><button class="secondary" data-action="review" data-result="hesitated" data-id="${range.id}">迷った</button><button class="secondary" data-action="review" data-result="forgot" data-id="${range.id}">忘れた</button></div></div></div>`).join("") : `<p class="muted">今日の復習範囲はありません。</p>`);
  }

  function renderForecast() {
    const host = $("forecast");
    if (!booksCache.length) { host.innerHTML = `<p class="muted">単語帳を登録すると日別計画を表示します。</p>`; return; }
    const combined = new Map(); let unplanned = 0;
    for (const book of booksCache) {
      const result = forecast(book); unplanned += result.unplanned.length;
      for (const [date, entry] of result.plan) {
        if (!combined.has(date)) combined.set(date, { newWords: 0, reviewWords: 0 });
        combined.get(date).newWords += entry.newWords;
        combined.get(date).reviewWords += entry.reviewWords;
      }
    }
    const end = booksCache.reduce((latest, book) => book.target_date > latest ? book.target_date : latest, today());
    const allDates = [];
    for (let date = today(); date <= end; date = dateAdd(date, 1)) allDates.push(date);
    const maxLoad = allDates.reduce((max, date) => {
      const row = combined.get(date) || { newWords: 0, reviewWords: 0 };
      return Math.max(max, row.newWords + row.reviewWords);
    }, 0);
    $("forecastStatus").textContent = unplanned
      ? `${unplanned}範囲は目標日までに新規学習を配置できません。開始日・目標日・語数を見直してください。`
      : `登録範囲を期限までに配置したシミュレーションです。日別最大負担は${maxLoad}語（新規＋復習）。実際の復習結果や実施日によって変わります。`;
    host.innerHTML = allDates.length ? `<div class="table-scroll"><table><thead><tr><th>日付</th><th>新規</th><th>復習</th><th>合計</th></tr></thead><tbody>${allDates.map(date => {
      const row = combined.get(date) || { newWords: 0, reviewWords: 0 };
      return `<tr><th>${date}</th><td>${row.newWords}語</td><td>${row.reviewWords}語</td><td>${row.newWords + row.reviewWords}語</td></tr>`;
    }).join("")}</tbody></table></div>` : `<p class="muted">表示できる期間がありません。</p>`;
  }

  function renderBooks() {
    const host = $("books");
    if (!booksCache.length) { host.innerHTML = `<p class="muted">登録済みの単語帳はありません。</p>`; return; }
    host.innerHTML = booksCache.map(book => {
      const ranges = activeRanges(book), completed = ranges.filter(learned).reduce((sum, range) => sum + wordsIn(range), 0);
      const percent = book.total_words ? Math.min(100, Math.round(completed * 100 / book.total_words)) : 0;
      const mastered = ranges.filter(isMastered).length;
      const rows = ranges.map(range => {
        const state = stateFor(range), status = isMastered(range) ? "定着" : learned(range) ? "学習済み" : "未学習";
        const due = state?.due_date ? `次回復習：${escapeHTML(state.due_date)}` : "次回復習：未設定";
        return `<details class="range-detail"><summary>${range.start_word}–${range.end_word}（${wordsIn(range)}語）・${status}</summary><div class="range-meta">${due} ・ 復習段階 ${Number(state?.stage || 0)}<br><span class="muted">履歴：${rangeHistory(range)}</span></div></details>`;
      }).join("");
      return `<article class="book-card"><div class="book-head"><div><strong>${escapeHTML(book.name)}</strong><div class="muted">${book.start_date} → ${book.target_date} ・ 総語数 ${book.total_words} ・ 1範囲 ${book.range_size}語</div></div><span>${percent}%</span></div><div class="progress-track" role="progressbar" aria-label="${escapeHTML(book.name)}の学習進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="width:${percent}%"></div></div><div class="muted">学習済み ${completed} / ${book.total_words}語 ・ 定着 ${mastered}範囲 / 有効範囲 ${ranges.length}</div><details class="range-list-details"><summary>範囲ごとの状態・学習履歴</summary><div class="range-list">${rows}</div></details><div class="book-tools"><button class="secondary" data-action="split" data-book="${book.id}">範囲を分割</button><button class="secondary" data-action="merge" data-book="${book.id}">隣接範囲を統合</button></div></article>`;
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
    const { error } = await db.rpc("record_initial_learning", { p_range_id: rangeId, p_learned_on: today() });
    if (error) throw error;
    await loadBooks();
  }
  async function recordReview(rangeId, result) {
    // RPCに学習履歴を記録させた後、結果に応じて次の復習段階・期限を明示的に更新。
    const { error: rpcError } = await db.rpc("record_range_review", { p_range_id: rangeId, p_result: result, p_review_date: today() });
    if (rpcError) throw rpcError;
    const range = booksCache.flatMap(activeRanges).find(item => item.id === rangeId);
    const state = stateFor(range);
    if (state) {
      const book = booksCache.find(item => activeRanges(item).some(candidate => candidate.id === rangeId));
      const intervals = autoIntervals(book.start_date, book.target_date);
      const oldStage = Math.max(0, Number(state.stage) || 0);
      const stage = result === "solid" ? Math.min(oldStage + 1, intervals.length - 1)
        : result === "forgot" ? 0 : Math.max(0, oldStage - 1);
      const gap = result === "forgot" ? 1 : Math.max(1, intervals[stage] || 1);
      const dueDate = dateAdd(today(), gap);
      const mastered = result === "solid" && stage === intervals.length - 1;
      const { error: updateError } = await db.from("range_skill_states").update({ stage, due_date: dueDate, mastered, interval_days: intervals }).eq("range_id", rangeId);
      if (updateError) throw updateError;
    }
    await loadBooks();
  }
  async function splitRange(bookId) {
    const ranges = activeRanges(booksCache.find(book => book.id === bookId));
    const pick = Number(prompt(`分割する範囲の番号を入力してください。\n${ranges.map((range, i) => `${i + 1}: ${range.start_word}–${range.end_word}`).join("\n")}`));
    const range = ranges[pick - 1]; if (!range) return;
    const point = Number(prompt(`${range.start_word}〜${range.end_word - 1} のどこで分割しますか？（その語番号が左側の末尾になります）`));
    if (!Number.isInteger(point)) return;
    const { error } = await db.rpc("split_study_range", { p_range_id: range.id, p_split_after: point });
    if (error) throw error; await loadBooks();
  }
  async function mergeRanges(bookId) {
    const ranges = activeRanges(booksCache.find(book => book.id === bookId)), pairs = [];
    for (let i = 0; i < ranges.length - 1; i++) if (ranges[i].end_word + 1 === ranges[i + 1].start_word) pairs.push([ranges[i], ranges[i + 1]]);
    if (!pairs.length) return alert("統合できる隣接範囲がありません。");
    const pick = Number(prompt(`統合する隣接範囲の番号を入力してください。\n${pairs.map((pair, i) => `${i + 1}: ${pair[0].start_word}–${pair[0].end_word} と ${pair[1].start_word}–${pair[1].end_word}`).join("\n")}`));
    const pair = pairs[pick - 1]; if (!pair) return;
    const { error } = await db.rpc("merge_study_ranges", { p_left_id: pair[0].id, p_right_id: pair[1].id });
    if (error) throw error; await loadBooks();
  }

  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault(); message("ログインリンクを送信しています…", true);
    const { error } = await db.auth.signInWithOtp({ email: $("email").value.trim(), options: { emailRedirectTo: cfg.APP_URL } });
    message(error ? error.message : "ログインリンクをメールで確認してください。", true);
  });
  $("bookForm").addEventListener("submit", createBook);
  ["totalWords", "startDate", "targetDate"].forEach(id => $(id).addEventListener("input", updateRangeEstimate));
  $("signOut").addEventListener("click", async () => { await db.auth.signOut(); });
  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]"); if (!button) return;
    button.disabled = true;
    try {
      const action = button.dataset.action;
      if (action === "learn") await recordLearn(button.dataset.id);
      if (action === "review") await recordReview(button.dataset.id, button.dataset.result);
      if (action === "split") await splitRange(button.dataset.book);
      if (action === "merge") await mergeRanges(button.dataset.book);
      message("");
    } catch (error) { message(error.message || "処理に失敗しました。"); button.disabled = false; }
  });
  async function refreshAuth() {
    const { data } = await db.auth.getSession();
    currentUser = data.session?.user || null;
    $("authPanel").classList.toggle("hidden", !!currentUser);
    $("appPanel").classList.toggle("hidden", !currentUser);
    $("signOut").classList.toggle("hidden", !currentUser);
    if (currentUser) { try { await loadBooks(); } catch (error) { message(error.message); } }
  }
  db.auth.onAuthStateChange((_event, session) => { currentUser = session?.user || null; refreshAuth(); });
  $("startDate").value = today(); $("targetDate").value = dateAdd(today(), 60);
  updateRangeEstimate(); refreshAuth();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(console.error);
})();
