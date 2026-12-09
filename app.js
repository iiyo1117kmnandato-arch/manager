(() => {
  "use strict";

  const cfg = window.APP_CONFIG;
  const { createClient } = window.supabase;
  const db = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  const $ = (id) => document.getElementById(id);
  const today = () => localISO(new Date());
  let currentUser = null;
  let booksCache = [];

  function localISO(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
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
    return String(value).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function message(text, isAuth = false) {
    $(isAuth ? "authMessage" : "appMessage").textContent = text || "";
  }

  // 学習日は期限までの日数の約65%とし、1範囲を10〜50語、5語単位に丸める。
  function autoRangeSize(totalWords, start, target) {
    if (!totalWords || !start || !target || target < start) return "";
    const days = Math.max(1, dayDiff(start, target) + 1);
    const learningDays = Math.max(1, Math.ceil(days * 0.65));
    const raw = totalWords / learningDays;
    const rounded = Math.round(raw / 5) * 5;
    return Math.min(50, Math.max(10, rounded));
  }

  function autoIntervals(start, target) {
    const totalDays = Math.max(1, dayDiff(start, target));
    const count = Math.min(5, Math.max(1, Math.floor(totalDays / 7)));
    if (count === 1) return [Math.max(1, totalDays)];
    const intervals = [];
    let previous = 0;
    for (let i = 1; i <= count; i++) {
      const value = Math.max(i, Math.round(totalDays * i / count));
      intervals.push(Math.max(1, value - previous));
      previous = value;
    }
    return intervals;
  }

  function updateRangeEstimate() {
    const words = Number($("totalWords").value);
    const start = $("startDate").value;
    const target = $("targetDate").value;
    const size = autoRangeSize(words, start, target);
    $("rangeSize").value = size;
    if (!size) {
      $("rangeHint").textContent = "総語数と日付を入力すると自動計算します。";
      return;
    }
    const count = Math.ceil(words / size);
    $("rangeHint").textContent =
      `約${count}範囲。期限までの日数と総語数から計算しました。最後の範囲は残り語数に合わせます。`;
  }

  async function loadBooks() {
    const { data, error } = await db.from("books")
      .select("*, book_skills(*), study_ranges(*, range_skill_states(*), study_logs(*))")
      .order("created_at", { ascending: false });

    if (error) throw error;
    booksCache = data || [];
    renderBooks();
    renderToday();
  }

  function getSkill(book) {
    return (book.book_skills || []).find(s => s.name === "Mastery Check")
      || (book.book_skills || [])[0];
  }

  function activeRanges(book) {
    return (book.study_ranges || [])
      .filter(r => r.active)
      .sort((a, b) => a.start_word - b.start_word);
  }

  function stateFor(range) {
    return (range.range_skill_states || [])[0] || null;
  }

  // RPCがログを返さない場合でも、状態テーブルの更新を進捗に反映する。
  function learned(range) {
    const state = stateFor(range);
    return (range.study_logs || []).length > 0
      || !!state?.due_date
      || !!state?.mastered
      || (state?.stage || 0) > 0;
  }

  function wordsIn(range) {
    return range.end_word - range.start_word + 1;
  }

  function forecast(book) {
    const start = today();
    const horizon = Math.max(1, dayDiff(start, book.target_date));
    const loads = new Map();

    function addLoad(date, amount) {
      if (date >= start && date <= book.target_date) {
        loads.set(date, (loads.get(date) || 0) + amount);
      }
    }

    // 登録済みの復習を期限まで投影する。
    for (const range of activeRanges(book)) {
      const state = stateFor(range);
      if (!state || !state.due_date) continue;
      let due = state.due_date;
      let stage = state.stage || 0;
      let guard = 0;
      while (due <= book.target_date && guard++ < 80) {
        if (due >= start) addLoad(due, wordsIn(range));
        const ix = Math.min(stage + 1, (state.interval_days || [1]).length);
        const gap = Math.max(1, (state.interval_days || [1])[ix - 1] || 1);
        due = dateAdd(due, gap);
        stage = Math.min(stage + 1, (state.interval_days || [1]).length - 1);
      }
    }

    const unlearned = activeRanges(book).filter(r => !learned(r));
    const intervals = autoIntervals(book.start_date, book.target_date);
    // 新規範囲は番号順に予定し、後の範囲が先に表示されないようにする。
    let earliestDate = start;

    // 未学習範囲を、既存復習と将来の復習負担が偏らない日へ仮置きする。
    for (const range of unlearned) {
      let bestDate = earliestDate;
      let bestScore = Infinity;
      const earliestOffset = Math.max(0, dayDiff(start, earliestDate));
      for (let offset = earliestOffset; offset <= horizon; offset++) {
        const candidate = dateAdd(start, offset);
        if (candidate > book.target_date) break;

        let score = 0;
        for (const [date, load] of loads) score += load * load;
        const size = wordsIn(range);
        score += Math.pow((loads.get(candidate) || 0) + size, 2);

        for (const gap of intervals) {
          const reviewDate = dateAdd(candidate, gap);
          if (reviewDate <= book.target_date) {
            score += Math.pow((loads.get(reviewDate) || 0) + size, 2);
          }
        }
        score += offset * size * 0.15;

        if (score < bestScore) {
          bestScore = score;
          bestDate = candidate;
        }
      }

      addLoad(bestDate, wordsIn(range));
      for (const gap of intervals) {
        const reviewDate = dateAdd(bestDate, gap);
        if (reviewDate <= book.target_date) addLoad(reviewDate, wordsIn(range));
      }
      range._plannedDate = bestDate;
      earliestDate = bestDate;
    }

    return loads;
  }

  function renderToday() {
    const date = today();
    const plannedNew = [];
    const dueReviews = [];
    let overdueCount = 0;
    let totalWords = 0;
    let learnedWords = 0;

    for (const book of booksCache) {
      const ranges = activeRanges(book);
      const loads = forecast(book);

      for (const range of ranges) {
        totalWords += wordsIn(range);
        if (learned(range)) learnedWords += wordsIn(range);

        if (!learned(range) && range._plannedDate === date) {
          plannedNew.push({ book, range });
        }
        const state = stateFor(range);
        if (learned(range) && state?.due_date && state.due_date <= date) {
          dueReviews.push({ book, range, state });
          if (state.due_date < date) overdueCount++;
        }
      }
    }

    const newVolume = plannedNew.reduce((n, x) => n + wordsIn(x.range), 0);
    const reviewVolume = dueReviews.reduce((n, x) => n + wordsIn(x.range), 0);
    const progress = totalWords ? Math.round(learnedWords * 100 / totalWords) : 0;

    $("todaySummary").innerHTML = `
      <div class="stat"><span>新規学習</span><strong>${newVolume}語</strong></div>
      <div class="stat"><span>復習</span><strong>${reviewVolume}語</strong></div>
      <div class="stat"><span>期限超過</span><strong>${overdueCount}範囲</strong></div>
      <div class="stat"><span>全体進捗</span><strong>${progress}%</strong></div>`;

    $("todayNew").innerHTML = `<h3>今日の新規学習範囲</h3>` +
      (plannedNew.length ? plannedNew.map(({ book, range }) => `
        <div class="range-card">
          <div class="range-row">
            <span>${escapeHTML(book.name)}：${range.start_word}–${range.end_word}（${wordsIn(range)}語）</span>
            <button data-action="learn" data-id="${range.id}">学習済みにする</button>
          </div>
        </div>`).join("") : `<p class="muted">今日の新規学習範囲はありません。</p>`);

    $("todayReviews").innerHTML = `<h3>今日の復習範囲</h3>` +
      (dueReviews.length ? dueReviews.map(({ book, range, state }) => `
        <div class="range-card">
          <div class="range-row">
            <span>
              ${escapeHTML(book.name)}：${range.start_word}–${range.end_word}
              <small class="${state.due_date < date ? "overdue" : "muted"}">
                ${state.due_date < date ? `期限超過：${state.due_date}` : `期限：${state.due_date}`}
              </small>
            </span>
            <div class="range-actions">
              <button data-action="review" data-result="solid" data-id="${range.id}">定着</button>
              <button class="secondary" data-action="review" data-result="hesitated" data-id="${range.id}">迷った</button>
              <button class="secondary" data-action="review" data-result="forgot" data-id="${range.id}">忘れた</button>
            </div>
          </div>
        </div>`).join("") : `<p class="muted">今日の復習範囲はありません。</p>`);
  }

  function renderBooks() {
    const host = $("books");
    if (!booksCache.length) {
      host.innerHTML = `<p class="muted">登録済みの単語帳はありません。</p>`;
      return;
    }

    host.innerHTML = booksCache.map(book => {
      const ranges = activeRanges(book);
      const doneWords = ranges.filter(learned).reduce((n, r) => n + wordsIn(r), 0);
      const percent = book.total_words ? Math.min(100, Math.round(doneWords * 100 / book.total_words)) : 0;
      return `
        <article class="book-card">
          <div class="book-head">
            <div>
              <strong>${escapeHTML(book.name)}</strong>
              <div class="muted">${book.start_date} → ${book.target_date} ・ 総語数 ${book.total_words} ・ 1範囲 ${book.range_size}語</div>
            </div>
            <span>${percent}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${percent}%"></div></div>
          <div class="muted">学習済み ${doneWords} / ${book.total_words}語 ・ 有効範囲 ${ranges.length}</div>
          <div class="book-tools">
            <button class="secondary" data-action="split" data-book="${book.id}">範囲を分割</button>
            <button class="secondary" data-action="merge" data-book="${book.id}">隣接範囲を統合</button>
          </div>
        </article>`;
    }).join("");
  }

  async function createBook(event) {
    event.preventDefault();
    message("");
    const name = $("bookName").value.trim();
    const start = $("startDate").value;
    const target = $("targetDate").value;
    const total = Number($("totalWords").value);
    const rangeSize = Number($("rangeSize").value);

    if (target < start) return message("目標完了日は開始日以降にしてください。");
    if (!rangeSize || total < 1) return message("総語数と日付を入力してください。");

    const { data: book, error: bookError } = await db.from("books").insert({
      user_id: currentUser.id, name, start_date: start, target_date: target,
      total_words: total, range_size: rangeSize
    }).select().single();
    if (bookError) return message(bookError.message);

    const { data: skill, error: skillError } = await db.from("book_skills").insert({
      book_id: book.id, name: "Mastery Check"
    }).select().single();
    if (skillError) return message(skillError.message);

    const ranges = [];
    for (let first = 1; first <= total; first += rangeSize) {
      ranges.push({
        book_id: book.id,
        start_word: first,
        end_word: Math.min(total, first + rangeSize - 1)
      });
    }

    const { data: insertedRanges, error: rangeError } = await db.from("study_ranges")
      .insert(ranges).select();
    if (rangeError) return message(rangeError.message);

    const intervals = autoIntervals(start, target);
    const states = insertedRanges.map(range => ({
      range_id: range.id, skill_id: skill.id, stage: 0,
      due_date: null, mastered: false, interval_days: intervals
    }));
    const { error: stateError } = await db.from("range_skill_states").insert(states);
    if (stateError) return message(stateError.message);

    $("bookForm").reset();
    updateRangeEstimate();
    await loadBooks();
    message("単語帳を登録しました。");
  }

  async function recordLearn(rangeId) {
    const { error } = await db.rpc("record_initial_learning", {
      p_range_id: rangeId, p_learned_on: today()
    });
    if (error) throw error;
    await loadBooks();
  }

  async function recordReview(rangeId, result) {
    const { error } = await db.rpc("record_range_review", {
      p_range_id: rangeId, p_result: result, p_review_date: today()
    });
    if (error) throw error;
    await loadBooks();
  }

  async function splitRange(bookId) {
    const book = booksCache.find(b => b.id === bookId);
    const ranges = activeRanges(book);
    const options = ranges.map((r, i) => `${i + 1}: ${r.start_word}–${r.end_word}`).join("\n");
    const pick = Number(prompt(`分割する範囲の番号を入力してください。\n${options}`));
    const range = ranges[pick - 1];
    if (!range) return;
    const point = Number(prompt(
      `${range.start_word}〜${range.end_word - 1} のどこで分割しますか？（その語番号が左側の末尾になります）`
    ));
    if (!Number.isInteger(point)) return;
    const { error } = await db.rpc("split_study_range", {
      p_range_id: range.id, p_split_after: point
    });
    if (error) throw error;
    await loadBooks();
  }

  async function mergeRanges(bookId) {
    const book = booksCache.find(b => b.id === bookId);
    const ranges = activeRanges(book);
    const pairs = [];
    for (let i = 0; i < ranges.length - 1; i++) {
      if (ranges[i].end_word + 1 === ranges[i + 1].start_word) pairs.push([ranges[i], ranges[i + 1]]);
    }
    if (!pairs.length) return alert("統合できる隣接範囲がありません。");

    const options = pairs.map((p, i) =>
      `${i + 1}: ${p[0].start_word}–${p[0].end_word} と ${p[1].start_word}–${p[1].end_word}`
    ).join("\n");
    const pick = Number(prompt(`統合する隣接範囲の番号を入力してください。\n${options}`));
    const pair = pairs[pick - 1];
    if (!pair) return;

    const { error } = await db.rpc("merge_study_ranges", {
      p_left_id: pair[0].id, p_right_id: pair[1].id
    });
    if (error) throw error;
    await loadBooks();
  }

  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    message("ログインリンクを送信しています…", true);
    const { error } = await db.auth.signInWithOtp({
      email: $("email").value.trim(),
      options: { emailRedirectTo: cfg.APP_URL }
    });
    message(error ? error.message : "ログインリンクをメールで確認してください。", true);
  });

  $("bookForm").addEventListener("submit", createBook);
  ["totalWords", "startDate", "targetDate"].forEach(id =>
    $(id).addEventListener("input", updateRangeEstimate)
  );

  $("signOut").addEventListener("click", async () => {
    await db.auth.signOut();
  });

  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    button.disabled = true;
    try {
      const action = button.dataset.action;
      if (action === "learn") await recordLearn(button.dataset.id);
      if (action === "review") await recordReview(button.dataset.id, button.dataset.result);
      if (action === "split") await splitRange(button.dataset.book);
      if (action === "merge") await mergeRanges(button.dataset.book);
      message("");
    } catch (error) {
      message(error.message || "処理に失敗しました。");
      button.disabled = false;
    }
  });

  async function refreshAuth() {
    const { data } = await db.auth.getSession();
    currentUser = data.session?.user || null;
    $("authPanel").classList.toggle("hidden", !!currentUser);
    $("appPanel").classList.toggle("hidden", !currentUser);
    $("signOut").classList.toggle("hidden", !currentUser);
    if (currentUser) {
      try { await loadBooks(); }
      catch (error) { message(error.message); }
    }
  }

  db.auth.onAuthStateChange((_event, session) => {
    currentUser = session?.user || null;
    refreshAuth();
  });

  $("startDate").value = today();
  $("targetDate").value = dateAdd(today(), 60);
  updateRangeEstimate();
  refreshAuth();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  }
})();
