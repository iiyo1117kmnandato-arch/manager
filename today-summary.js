(() => {
  "use strict";
  const summary = document.getElementById("todaySummary");
  const newHost = document.getElementById("todayNew");
  const reviewHost = document.getElementById("todayReviews");
  const booksHost = document.getElementById("books");
  if (!summary || !newHost || !reviewHost || !booksHost) return;

  function parseRange(text) {
    const match = text.trim().match(/^(.*)：\s*(\d+)\s*[–-]\s*(\d+)/);
    if (!match) return null;
    return { bookName: match[1].trim(), words: Math.max(0, Number(match[3]) - Number(match[2]) + 1) };
  }

  function renderPerBookSummary() {
    const byBook = new Map();
    const ensure = name => {
      if (!byBook.has(name)) byBook.set(name, { newWords: 0, reviewWords: 0, overdue: 0, progress: 0 });
      return byBook.get(name);
    };

    booksHost.querySelectorAll(":scope > .book-card").forEach(card => {
      const name = card.querySelector(".book-head strong")?.textContent?.trim();
      if (!name) return;
      const data = ensure(name);
      data.progress = Number(card.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")) || 0;
    });

    newHost.querySelectorAll(".range-card .range-row > span").forEach(span => {
      const range = parseRange(span.textContent || "");
      if (range) ensure(range.bookName).newWords += range.words;
    });
    reviewHost.querySelectorAll(".range-card .range-row > span").forEach(span => {
      const range = parseRange(span.textContent || "");
      if (!range) return;
      const data = ensure(range.bookName);
      data.reviewWords += range.words;
      if (span.querySelector(".overdue")) data.overdue += 1;
    });

    if (!byBook.size) {
      summary.innerHTML = `<p class="muted">単語帳を登録すると、単語帳ごとの今日の進捗を表示します。</p>`;
      return;
    }
    summary.innerHTML = [...byBook.entries()].map(([name, data]) => `
      <section class="today-book-summary">
        <h3>${name.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]))}</h3>
        <div class="summary-grid">
          <div class="stat"><span>新規学習</span><strong>${data.newWords}語</strong></div>
          <div class="stat"><span>復習</span><strong>${data.reviewWords}語</strong></div>
          <div class="stat"><span>期限超過</span><strong>${data.overdue}範囲</strong></div>
          <div class="stat"><span>単語帳進捗</span><strong>${data.progress}%</strong></div>
        </div>
      </section>`).join("");
  }

  const observer = new MutationObserver(renderPerBookSummary);
  [newHost, reviewHost, booksHost].forEach(node => observer.observe(node, { childList: true, subtree: true }));
  renderPerBookSummary();
})();
