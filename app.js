/* ==========================================================================
   Ngoại Khoa Thú Y (NKTY) — Interactive Exam Prep Application
   ========================================================================== */

(function () {
  "use strict";

  const QUESTIONS = window.NKTY_QUESTIONS || [];
  const TOPICS = window.NKTY_TOPICS || [];
  const TOPIC_MAP = Object.fromEntries(TOPICS.map((t) => [t.id, t]));
  const LETTERS = ["A", "B", "C", "D"];
  const STORAGE_KEY = "nkty_exam_prep_v1";

  // --------------------------------------------------------------------------
  // Persistent & Session State
  // --------------------------------------------------------------------------

  const defaultProgress = () => ({
    practiceAnswers: {}, // { [qid]: "A"|"B"|"C"|"D" }
    bookmarks: {},       // { [qid]: true }
    flashKnown: {},      // { [qid]: "known" | "review" }
    examHistory: []      // [{ date, score, total, seconds }]
  });

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProgress();
      const parsed = JSON.parse(raw);
      return {
        practiceAnswers: parsed.practiceAnswers || {},
        bookmarks: parsed.bookmarks || {},
        flashKnown: parsed.flashKnown || {},
        examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : []
      };
    } catch {
      return defaultProgress();
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
    updateGlobalMasteryPill();
  }

  const state = {
    mode: "practice", // practice | exam | flashcard | bank
    progress: loadProgress(),

    // Practice state
    practice: {
      topic: "all",
      status: "all", // all | unanswered | wrong | bookmarked
      search: "",
      shuffleQuestions: false,
      shuffleOptions: false,
      showVi: true,
      orderIds: QUESTIONS.map((q) => q.id),
      optionOrders: {},
      currentIndex: 0
    },

    // Exam state
    exam: {
      phase: "setup", // setup | active | results
      preset: "standard40", // quick20 | standard40 | full86 | mistakes
      topicFilter: "all",
      shuffleOptions: true,
      durationSeconds: 35 * 60,
      remainingSeconds: 35 * 60,
      startedAt: null,
      elapsedSeconds: 0,
      timerId: null,
      questionIds: [],
      optionOrders: {},
      answers: {}, // { [qid]: "A" }
      flags: {},   // { [qid]: true }
      currentIndex: 0,
      reviewFilter: "all" // all | wrong | correct | flagged
    },

    // Flashcard state
    flashcard: {
      topic: "all",
      filterMode: "all", // all | review | bookmarked
      shuffle: false,
      orderIds: QUESTIONS.map((q) => q.id),
      currentIndex: 0,
      flipped: false,
      showOptionsHint: false
    },

    // Question Bank state
    bank: {
      topic: "all",
      search: "",
      showAnswers: true,
      showExplanations: true
    }
  };

  // --------------------------------------------------------------------------
  // Utilities
  // --------------------------------------------------------------------------

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getQuestionById(id) {
    return QUESTIONS.find((q) => q.id === id);
  }

  function getOrderedOptions(q, optionOrdersMap, shouldShuffle) {
    if (!shouldShuffle) {
      return LETTERS.map((k) => ({
        displayKey: k,
        origKey: k,
        text: q.options[k]
      }));
    }
    if (!optionOrdersMap[q.id]) {
      optionOrdersMap[q.id] = shuffleArray(LETTERS);
    }
    return optionOrdersMap[q.id].map((origKey, idx) => ({
      displayKey: LETTERS[idx],
      origKey,
      text: q.options[origKey]
    }));
  }

  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function matchesSearch(q, term) {
    if (!term) return true;
    const t = term.trim().toLowerCase();
    if (!t) return true;
    const hay = [
      `câu ${q.id}`,
      `question ${q.id}`,
      q.sourceNum,
      q.question,
      q.viQuestion,
      q.explanation,
      ...Object.values(q.options)
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(t);
  }

  function updateGlobalMasteryPill() {
    const el = document.getElementById("global-mastery-text");
    if (!el) return;
    let correctCount = 0;
    for (const q of QUESTIONS) {
      if (state.progress.practiceAnswers[q.id] === q.answer) {
        correctCount++;
      }
    }
    el.textContent = `${correctCount}/${QUESTIONS.length} đúng`;
  }

  // --------------------------------------------------------------------------
  // Modal Confirmation
  // --------------------------------------------------------------------------

  let modalConfirmHandler = null;

  function showConfirmModal(title, message, confirmLabel, onConfirm) {
    const backdrop = document.getElementById("confirm-modal");
    document.getElementById("modal-title").textContent = title;
    document.getElementById("modal-message").textContent = message;
    const btnOk = document.getElementById("modal-confirm");
    btnOk.textContent = confirmLabel || "Đồng ý";
    modalConfirmHandler = onConfirm;
    backdrop.classList.remove("hidden");
  }

  function closeConfirmModal() {
    document.getElementById("confirm-modal").classList.add("hidden");
    modalConfirmHandler = null;
  }

  // --------------------------------------------------------------------------
  // Mode Switching
  // --------------------------------------------------------------------------

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll(".mode-tab").forEach((btn) => {
      const isActive = btn.dataset.mode === mode;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    render();
  }

  // --------------------------------------------------------------------------
  // PRACTICE MODE
  // --------------------------------------------------------------------------

  function getFilteredPracticeQuestions() {
    const p = state.practice;
    return p.orderIds
      .map(getQuestionById)
      .filter(Boolean)
      .filter((q) => (p.topic === "all" ? true : q.topic === p.topic))
      .filter((q) => {
        const chosen = state.progress.practiceAnswers[q.id];
        if (p.status === "unanswered") return !chosen;
        if (p.status === "wrong") return chosen && chosen !== q.answer;
        if (p.status === "bookmarked") return !!state.progress.bookmarks[q.id];
        return true;
      })
      .filter((q) => matchesSearch(q, p.search));
  }

  function renderPracticeShell() {
    const main = document.getElementById("main-content");
    const p = state.practice;
    const wrongCount = QUESTIONS.filter(
      (q) =>
        state.progress.practiceAnswers[q.id] &&
        state.progress.practiceAnswers[q.id] !== q.answer
    ).length;
    const bookmarkedCount = Object.keys(state.progress.bookmarks).filter(
      (id) => state.progress.bookmarks[id]
    ).length;

    main.innerHTML = `
      <section class="card toolbar-card" aria-label="Bộ lọc câu hỏi">
        <div class="toolbar-top">
          <div class="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
            </svg>
            <input type="text" id="practice-search" placeholder="Tìm câu hỏi (tiếng Anh, tiếng Việt, tên dụng cụ, chỉ khâu...)" value="${escapeHtml(p.search)}" />
            ${p.search ? `<button class="search-clear" id="practice-search-clear" title="Xóa tìm kiếm">×</button>` : ""}
          </div>
          <div class="toggle-group">
            <label class="toggle-chip ${p.showVi ? "active" : ""}">
              <input type="checkbox" id="toggle-vi" ${p.showVi ? "checked" : ""} />
              <span>Dịch &amp; gợi ý</span>
            </label>
            <label class="toggle-chip ${p.shuffleQuestions ? "active" : ""}">
              <input type="checkbox" id="toggle-shuffle-q" ${p.shuffleQuestions ? "checked" : ""} />
              <span>Xáo câu hỏi</span>
            </label>
            <label class="toggle-chip ${p.shuffleOptions ? "active" : ""}">
              <input type="checkbox" id="toggle-shuffle-opt" ${p.shuffleOptions ? "checked" : ""} />
              <span>Xáo A-D</span>
            </label>
          </div>
        </div>

        <div class="chip-row" id="practice-topic-chips">
          <span class="chip-label">Chuyên đề:</span>
          <button class="filter-chip ${p.topic === "all" ? "active" : ""}" data-topic="all">Tất cả (${QUESTIONS.length})</button>
          ${TOPICS.map((t) => {
            const cnt = QUESTIONS.filter((q) => q.topic === t.id).length;
            return `<button class="filter-chip ${p.topic === t.id ? "active" : ""}" data-topic="${t.id}">${escapeHtml(t.short)} (${cnt})</button>`;
          }).join("")}
        </div>

        <div class="chip-row" id="practice-status-chips">
          <span class="chip-label">Trạng thái:</span>
          <button class="filter-chip ${p.status === "all" ? "active" : ""}" data-status="all">Tất cả</button>
          <button class="filter-chip ${p.status === "unanswered" ? "active" : ""}" data-status="unanswered">Chưa làm</button>
          <button class="filter-chip ${p.status === "wrong" ? "active" : ""}" data-status="wrong">Làm sai (${wrongCount})</button>
          <button class="filter-chip ${p.status === "bookmarked" ? "active" : ""}" data-status="bookmarked">Đánh dấu ★ (${bookmarkedCount})</button>
        </div>
      </section>

      <div id="practice-workspace"></div>
    `;

    // Wire events without full toolbar re-render on search typing
    const searchInput = document.getElementById("practice-search");
    searchInput.addEventListener("input", (e) => {
      state.practice.search = e.target.value;
      state.practice.currentIndex = 0;
      renderPracticeWorkspace();
      const existingClear = document.getElementById("practice-search-clear");
      if (state.practice.search && !existingClear) {
        const btn = document.createElement("button");
        btn.className = "search-clear";
        btn.id = "practice-search-clear";
        btn.title = "Xóa tìm kiếm";
        btn.textContent = "×";
        btn.addEventListener("click", () => {
          state.practice.search = "";
          state.practice.currentIndex = 0;
          renderPracticeShell();
        });
        searchInput.parentElement.appendChild(btn);
      } else if (!state.practice.search && existingClear) {
        existingClear.remove();
      }
    });

    const clearBtn = document.getElementById("practice-search-clear");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        state.practice.search = "";
        state.practice.currentIndex = 0;
        renderPracticeShell();
      });
    }

    document.getElementById("toggle-vi").addEventListener("change", (e) => {
      state.practice.showVi = e.target.checked;
      e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      renderPracticeWorkspace();
    });

    document.getElementById("toggle-shuffle-q").addEventListener("change", (e) => {
      state.practice.shuffleQuestions = e.target.checked;
      state.practice.orderIds = e.target.checked
        ? shuffleArray(QUESTIONS.map((q) => q.id))
        : QUESTIONS.map((q) => q.id);
      state.practice.currentIndex = 0;
      e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      renderPracticeWorkspace();
    });

    document.getElementById("toggle-shuffle-opt").addEventListener("change", (e) => {
      state.practice.shuffleOptions = e.target.checked;
      state.practice.optionOrders = {};
      e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      renderPracticeWorkspace();
    });

    document.querySelectorAll("#practice-topic-chips .filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.practice.topic = btn.dataset.topic;
        state.practice.currentIndex = 0;
        renderPracticeShell();
      });
    });

    document.querySelectorAll("#practice-status-chips .filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.practice.status = btn.dataset.status;
        state.practice.currentIndex = 0;
        renderPracticeShell();
      });
    });

    renderPracticeWorkspace();
  }

  function syncPaletteScroll(paletteId, prevScrollTop) {
    const palette = document.getElementById(paletteId);
    if (!palette) return;
    if (typeof prevScrollTop === "number") {
      palette.scrollTop = prevScrollTop;
    }
    const activeItem = palette.querySelector(".palette-item.current");
    if (!activeItem) return;
    const itemTop = activeItem.offsetTop;
    const itemBottom = itemTop + activeItem.offsetHeight;
    const viewTop = palette.scrollTop;
    const viewBottom = viewTop + palette.clientHeight;
    if (itemTop < viewTop) {
      palette.scrollTop = Math.max(0, itemTop - 8);
    } else if (itemBottom > viewBottom) {
      palette.scrollTop = itemBottom - palette.clientHeight + 8;
    }
  }

  function renderPracticeWorkspace() {
    const container = document.getElementById("practice-workspace");
    if (!container) return;
    const prevPaletteScroll = document.getElementById("practice-palette")?.scrollTop ?? null;

    const list = getFilteredPracticeQuestions();
    if (list.length === 0) {
      container.innerHTML = `
        <div class="card empty-state">
          <h3>Không tìm thấy câu hỏi phù hợp</h3>
          <p>Thử bỏ bộ lọc trạng thái, chọn lại chuyên đề hoặc xóa từ khóa tìm kiếm.</p>
          <button class="btn-primary" id="btn-reset-filters">Hiển thị tất cả 86 câu</button>
        </div>
      `;
      document.getElementById("btn-reset-filters").addEventListener("click", () => {
        state.practice.topic = "all";
        state.practice.status = "all";
        state.practice.search = "";
        state.practice.currentIndex = 0;
        renderPracticeShell();
      });
      return;
    }

    if (state.practice.currentIndex >= list.length) {
      state.practice.currentIndex = list.length - 1;
    }
    if (state.practice.currentIndex < 0) {
      state.practice.currentIndex = 0;
    }

    const q = list[state.practice.currentIndex];
    const chosenOrig = state.progress.practiceAnswers[q.id] || null;
    const isAnswered = !!chosenOrig;
    const isCorrect = chosenOrig === q.answer;
    const isBookmarked = !!state.progress.bookmarks[q.id];
    const topicObj = TOPIC_MAP[q.topic];
    const options = getOrderedOptions(q, state.practice.optionOrders, state.practice.shuffleOptions);

    // Stats across ALL 86 questions
    let totalCorrect = 0;
    let totalWrong = 0;
    for (const item of QUESTIONS) {
      const ans = state.progress.practiceAnswers[item.id];
      if (ans) {
        if (ans === item.answer) totalCorrect++;
        else totalWrong++;
      }
    }
    const totalPending = QUESTIONS.length - totalCorrect - totalWrong;
    const pctCorrect = (totalCorrect / QUESTIONS.length) * 100;
    const pctWrong = (totalWrong / QUESTIONS.length) * 100;

    // Correct display letter for feedback
    const correctDisplayOpt = options.find((o) => o.origKey === q.answer);
    const correctDisplayLetter = correctDisplayOpt ? correctDisplayOpt.displayKey : q.answer;

    container.innerHTML = `
      <div class="workspace-grid">
        <article class="card question-card" aria-live="polite">
          <div class="question-meta">
            <div class="meta-badges">
              <span class="q-index-badge">Câu ${state.practice.currentIndex + 1} / ${list.length}</span>
              <span class="q-source-badge">Đề cương #${q.id}${q.sourceNum !== `Question ${q.id}` ? ` · ${escapeHtml(q.sourceNum)}` : ""}</span>
              <span class="q-topic-badge">${escapeHtml(topicObj ? topicObj.name : q.topic)}</span>
            </div>
            <button class="bookmark-btn ${isBookmarked ? "active" : ""}" id="btn-bookmark" title="Đánh dấu câu cần ôn lại (Phím S)">
              <svg viewBox="0 0 24 24" fill="${isBookmarked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
              </svg>
              <span>${isBookmarked ? "Đã đánh dấu" : "Đánh dấu"}</span>
            </button>
          </div>

          <h2 class="question-stem">${escapeHtml(q.question)}</h2>
          ${state.practice.showVi ? `<p class="question-vi">${escapeHtml(q.viQuestion)}</p>` : ""}

          <div class="options-list" role="group" aria-label="Các lựa chọn trả lời">
            ${options
              .map((opt) => {
                let cls = "option-btn";
                let statusIcon = "";
                if (isAnswered) {
                  if (opt.origKey === q.answer) {
                    cls += " correct";
                    statusIcon = "✓";
                  } else if (opt.origKey === chosenOrig) {
                    cls += " wrong";
                    statusIcon = "✕";
                  }
                }
                return `
                  <button class="${cls}" data-orig="${opt.origKey}" ${isAnswered ? "disabled" : ""}>
                    <span class="option-letter">${opt.displayKey}</span>
                    <span class="option-text">${escapeHtml(opt.text)}</span>
                    ${statusIcon ? `<span class="option-status-icon">${statusIcon}</span>` : ""}
                  </button>
                `;
              })
              .join("")}
          </div>

          ${
            isAnswered
              ? `
            <div class="feedback-panel">
              <div class="feedback-banner ${isCorrect ? "is-correct" : "is-wrong"}">
                <span>${isCorrect ? "✓ Chính xác!" : `✕ Chưa đúng — Đáp án đúng là ${correctDisplayLetter}`}</span>
              </div>
              <div class="feedback-body">
                <strong>Giải thích &amp; ghi nhớ:</strong> ${escapeHtml(q.explanation)}
                ${q.warning ? `<div class="warning-note">⚠ ${escapeHtml(q.warning)}</div>` : ""}
              </div>
            </div>
          `
              : ""
          }

          <div class="question-footer">
            <div class="nav-buttons">
              <button class="btn-secondary" id="btn-prev" ${state.practice.currentIndex === 0 ? "disabled" : ""}>← Câu trước</button>
              ${
                isAnswered
                  ? `<button class="btn-secondary" id="btn-retry-q" title="Xóa lựa chọn câu này (Phím R)">Làm lại câu này</button>`
                  : ""
              }
            </div>
            <button class="btn-primary" id="btn-next" ${state.practice.currentIndex === list.length - 1 ? "disabled" : ""}>
              Câu tiếp →
            </button>
          </div>

          <div class="shortcut-hint">
            <span>Phím tắt:</span>
            <span class="kbd">A</span>-<span class="kbd">D</span> hoặc <span class="kbd">1</span>-<span class="kbd">4</span> chọn đáp án ·
            <span class="kbd">←</span> <span class="kbd">→</span> chuyển câu ·
            <span class="kbd">S</span> đánh dấu
          </div>
        </article>

        <aside class="card sidebar-card">
          <div class="sidebar-title">
            <span>Tiến độ tổng (86 câu)</span>
            <span>${Math.round(pctCorrect)}%</span>
          </div>
          <div class="stats-mini-grid">
            <div class="stat-mini is-correct">
              <strong>${totalCorrect}</strong>
              <span>Đúng</span>
            </div>
            <div class="stat-mini is-wrong">
              <strong>${totalWrong}</strong>
              <span>Sai</span>
            </div>
            <div class="stat-mini">
              <strong>${totalPending}</strong>
              <span>Chưa làm</span>
            </div>
          </div>
          <div class="progress-bar-track" aria-hidden="true">
            <div class="progress-fill-correct" style="width:${pctCorrect}%"></div>
            <div class="progress-fill-wrong" style="width:${pctWrong}%"></div>
          </div>

          <div class="sidebar-title">
            <span>Danh sách đang lọc</span>
            <span>${list.length} câu</span>
          </div>
          <div class="palette-grid" id="practice-palette">
            ${list
              .map((item, idx) => {
                const ans = state.progress.practiceAnswers[item.id];
                const bm = state.progress.bookmarks[item.id];
                const classes = ["palette-item"];
                if (idx === state.practice.currentIndex) classes.push("current");
                if (ans) classes.push(ans === item.answer ? "correct" : "wrong");
                if (bm) classes.push("flagged");
                return `<button class="${classes.join(" ")}" data-idx="${idx}" title="Câu ${item.id}">${item.id}</button>`;
              })
              .join("")}
          </div>

          <div class="palette-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--green-50);border-color:var(--green-600)"></span>Đúng</span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--red-50);border-color:var(--red-600)"></span>Sai</span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--amber-600);border-color:var(--amber-600);border-radius:50%"></span>Đánh dấu</span>
          </div>

          ${
            totalWrong > 0
              ? `<button class="btn-outline-danger" id="btn-drill-wrong" style="width:100%;margin-top:14px;justify-content:center;">Ôn ${totalWrong} câu làm sai</button>`
              : ""
          }
        </aside>
      </div>
    `;

    // Option selection
    container.querySelectorAll(".option-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.progress.practiceAnswers[q.id]) return;
        state.progress.practiceAnswers[q.id] = btn.dataset.orig;
        saveProgress();
        renderPracticeWorkspace();
        updateStatusCountsInToolbar();
      });
    });

    document.getElementById("btn-bookmark").addEventListener("click", () => {
      if (state.progress.bookmarks[q.id]) {
        delete state.progress.bookmarks[q.id];
      } else {
        state.progress.bookmarks[q.id] = true;
      }
      saveProgress();
      renderPracticeWorkspace();
      updateStatusCountsInToolbar();
    });

    const btnPrev = document.getElementById("btn-prev");
    if (btnPrev) {
      btnPrev.addEventListener("click", () => {
        if (state.practice.currentIndex > 0) {
          state.practice.currentIndex--;
          renderPracticeWorkspace();
        }
      });
    }

    const btnNext = document.getElementById("btn-next");
    if (btnNext) {
      btnNext.addEventListener("click", () => {
        if (state.practice.currentIndex < list.length - 1) {
          state.practice.currentIndex++;
          renderPracticeWorkspace();
        }
      });
    }

    const btnRetry = document.getElementById("btn-retry-q");
    if (btnRetry) {
      btnRetry.addEventListener("click", () => {
        delete state.progress.practiceAnswers[q.id];
        saveProgress();
        renderPracticeWorkspace();
        updateStatusCountsInToolbar();
      });
    }

    container.querySelectorAll("#practice-palette .palette-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.practice.currentIndex = Number(btn.dataset.idx);
        renderPracticeWorkspace();
      });
    });

    const btnDrillWrong = document.getElementById("btn-drill-wrong");
    if (btnDrillWrong) {
      btnDrillWrong.addEventListener("click", () => {
        state.practice.topic = "all";
        state.practice.status = "wrong";
        state.practice.currentIndex = 0;
        renderPracticeShell();
      });
    }

    syncPaletteScroll("practice-palette", prevPaletteScroll);
  }

  function updateStatusCountsInToolbar() {
    const row = document.getElementById("practice-status-chips");
    if (!row) return;
    const wrongCount = QUESTIONS.filter(
      (q) =>
        state.progress.practiceAnswers[q.id] &&
        state.progress.practiceAnswers[q.id] !== q.answer
    ).length;
    const bookmarkedCount = Object.keys(state.progress.bookmarks).filter(
      (id) => state.progress.bookmarks[id]
    ).length;
    const wrongBtn = row.querySelector('[data-status="wrong"]');
    const bmBtn = row.querySelector('[data-status="bookmarked"]');
    if (wrongBtn) wrongBtn.textContent = `Làm sai (${wrongCount})`;
    if (bmBtn) bmBtn.textContent = `Đánh dấu ★ (${bookmarkedCount})`;
  }

  // --------------------------------------------------------------------------
  // MOCK EXAM MODE
  // --------------------------------------------------------------------------

  const EXAM_PRESETS = {
    quick20: { label: "Đề nhanh 20 câu", count: 20, minutes: 15, desc: "Ôn tập tốc độ · 15 phút" },
    standard40: { label: "Đề chuẩn 40 câu", count: 40, minutes: 30, desc: "Mô phỏng kiểm tra · 30 phút" },
    full86: { label: "Tổng lực 86 câu", count: 86, minutes: 60, desc: "Toàn bộ đề cương · 60 phút" },
    mistakes: { label: "Thi lại câu sai/đánh dấu", count: 0, minutes: 20, desc: "Tập trung điểm yếu" }
  };

  function stopExamTimer() {
    if (state.exam.timerId) {
      clearInterval(state.exam.timerId);
      state.exam.timerId = null;
    }
  }

  function startExam() {
    const ex = state.exam;
    let pool = QUESTIONS.filter((q) =>
      ex.topicFilter === "all" ? true : q.topic === ex.topicFilter
    );

    if (ex.preset === "mistakes") {
      const weak = pool.filter(
        (q) =>
          state.progress.bookmarks[q.id] ||
          (state.progress.practiceAnswers[q.id] &&
            state.progress.practiceAnswers[q.id] !== q.answer)
      );
      if (weak.length === 0) {
        showConfirmModal(
          "Chưa có câu sai hoặc đánh dấu",
          "Hiện bạn chưa có câu làm sai hay đánh dấu nào trong phần Luyện tập. Hãy chọn đề 20, 40 hoặc 86 câu để thi thử!",
          "Đã hiểu",
          () => closeConfirmModal()
        );
        return;
      }
      pool = weak;
    }

    const presetInfo = EXAM_PRESETS[ex.preset];
    const targetCount =
      ex.preset === "mistakes" ? pool.length : Math.min(presetInfo.count, pool.length);
    const chosenIds = shuffleArray(pool.map((q) => q.id)).slice(0, targetCount);

    const mins =
      ex.preset === "mistakes" ? Math.max(5, Math.ceil(targetCount * 0.75)) : presetInfo.minutes;

    stopExamTimer();
    ex.phase = "active";
    ex.questionIds = chosenIds;
    ex.optionOrders = {};
    ex.answers = {};
    ex.flags = {};
    ex.currentIndex = 0;
    ex.durationSeconds = mins * 60;
    ex.remainingSeconds = mins * 60;
    ex.startedAt = Date.now();
    ex.elapsedSeconds = 0;
    ex.reviewFilter = "all";

    ex.timerId = setInterval(() => {
      ex.remainingSeconds--;
      const timerEl = document.getElementById("exam-timer-display");
      if (timerEl) {
        timerEl.textContent = formatTime(ex.remainingSeconds);
        const pill = timerEl.closest(".timer-pill");
        if (pill) {
          pill.classList.toggle("is-warning", ex.remainingSeconds <= 300 && ex.remainingSeconds > 60);
          pill.classList.toggle("is-danger", ex.remainingSeconds <= 60);
        }
      }
      if (ex.remainingSeconds <= 0) {
        submitExam(true);
      }
    }, 1000);

    render();
  }

  function submitExam(autoTimeout = false) {
    stopExamTimer();
    const ex = state.exam;
    ex.elapsedSeconds = Math.min(
      ex.durationSeconds,
      Math.max(1, ex.durationSeconds - ex.remainingSeconds)
    );
    ex.phase = "results";

    let score = 0;
    for (const id of ex.questionIds) {
      const q = getQuestionById(id);
      if (q && ex.answers[id] === q.answer) {
        score++;
      } else if (q && ex.answers[id] && ex.answers[id] !== q.answer) {
        // Also record mistake so student can drill it later
        state.progress.practiceAnswers[id] = ex.answers[id];
      }
    }

    state.progress.examHistory.unshift({
      date: new Date().toLocaleString("vi-VN"),
      score,
      total: ex.questionIds.length,
      seconds: ex.elapsedSeconds,
      autoTimeout
    });
    state.progress.examHistory = state.progress.examHistory.slice(0, 8);
    saveProgress();
    if (autoTimeout && state.mode !== "exam") {
      setMode("exam");
    } else {
      render();
    }
  }

  function renderExamMode() {
    const main = document.getElementById("main-content");
    const ex = state.exam;

    if (ex.phase === "setup") {
      const mistakeCount = QUESTIONS.filter(
        (q) =>
          state.progress.bookmarks[q.id] ||
          (state.progress.practiceAnswers[q.id] &&
            state.progress.practiceAnswers[q.id] !== q.answer)
      ).length;

      main.innerHTML = `
        <div class="exam-setup-wrap">
          <div class="exam-hero">
            <h2>Phòng Thi Thử Ngoại Khoa Thú Y</h2>
            <p>Mô phỏng áp lực thời gian thật, không hiện đáp án trước khi nộp bài, chấm điểm và phân tích chi tiết theo từng chuyên đề.</p>
          </div>

          <section class="card exam-config-card">
            <span class="chip-label">1. Chọn cấu trúc đề thi</span>
            <div class="preset-grid">
              ${Object.entries(EXAM_PRESETS)
                .map(([key, cfg]) => {
                  const sub =
                    key === "mistakes"
                      ? `Hiện có ${mistakeCount} câu cần ôn`
                      : cfg.desc;
                  return `
                    <button class="preset-card ${ex.preset === key ? "active" : ""}" data-preset="${key}">
                      <strong>${escapeHtml(cfg.label)}</strong>
                      <span>${escapeHtml(sub)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>

            <div class="chip-row" style="margin-bottom: 18px;">
              <span class="chip-label">2. Phạm vi:</span>
              <button class="filter-chip ${ex.topicFilter === "all" ? "active" : ""}" data-exam-topic="all">Toàn bộ chuyên đề</button>
              ${TOPICS.map(
                (t) => `<button class="filter-chip ${ex.topicFilter === t.id ? "active" : ""}" data-exam-topic="${t.id}">${escapeHtml(t.short)}</button>`
              ).join("")}
            </div>

            <div class="toolbar-top" style="padding-top: 8px; border-top: 1px solid var(--border);">
              <label class="toggle-chip ${ex.shuffleOptions ? "active" : ""}">
                <input type="checkbox" id="exam-shuffle-opt" ${ex.shuffleOptions ? "checked" : ""} />
                <span>Xáo thứ tự đáp án A-D</span>
              </label>

              <button class="btn-primary" id="btn-start-exam">Bắt đầu làm bài →</button>
            </div>
          </section>

          ${
            state.progress.examHistory.length > 0
              ? `
            <section class="card" style="padding: 18px 22px; margin-top: 18px;">
              <div class="sidebar-title" style="margin-bottom: 10px;">
                <span>Lịch sử thi thử gần đây</span>
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;">
                ${state.progress.examHistory
                  .map((h) => {
                    const pct = Math.round((h.score / h.total) * 100);
                    return `
                      <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;border-radius:10px;background:var(--bg-tint);border:1px solid var(--border);font-size:0.86rem;">
                        <span><strong>${h.score}/${h.total}</strong> (${pct}%) · Thời gian: ${formatTime(h.seconds)}</span>
                        <span style="color:var(--text-muted);font-size:0.8rem;">${escapeHtml(h.date)}</span>
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </section>
          `
              : ""
          }
        </div>
      `;

      main.querySelectorAll(".preset-card").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.exam.preset = btn.dataset.preset;
          renderExamMode();
        });
      });

      main.querySelectorAll("[data-exam-topic]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.exam.topicFilter = btn.dataset.examTopic;
          renderExamMode();
        });
      });

      document.getElementById("exam-shuffle-opt").addEventListener("change", (e) => {
        state.exam.shuffleOptions = e.target.checked;
        e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      });

      document.getElementById("btn-start-exam").addEventListener("click", startExam);
      return;
    }

    if (ex.phase === "active") {
      const prevExamPaletteScroll = document.getElementById("exam-palette")?.scrollTop ?? null;
      const qId = ex.questionIds[ex.currentIndex];
      const q = getQuestionById(qId);
      const chosenOrig = ex.answers[qId] || null;
      const isFlagged = !!ex.flags[qId];
      const options = getOrderedOptions(q, ex.optionOrders, ex.shuffleOptions);
      const answeredCount = Object.keys(ex.answers).length;
      const total = ex.questionIds.length;
      const pctDone = (answeredCount / total) * 100;

      main.innerHTML = `
        <div class="card exam-bar">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <div class="timer-pill ${ex.remainingSeconds <= 60 ? "is-danger" : ex.remainingSeconds <= 300 ? "is-warning" : ""}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/>
              </svg>
              <span id="exam-timer-display">${formatTime(ex.remainingSeconds)}</span>
            </div>
            <span style="font-size:0.9rem;font-weight:600;color:var(--text-body);">
              Đã chọn: <strong>${answeredCount}/${total}</strong> câu
            </span>
          </div>

          <div style="display:flex;align-items:center;gap:10px;">
            <button class="btn-secondary" id="btn-quit-exam">Thoát bài thi</button>
            <button class="btn-primary" id="btn-submit-exam">Nộp bài</button>
          </div>
        </div>

        <div class="workspace-grid">
          <article class="card question-card">
            <div class="question-meta">
              <div class="meta-badges">
                <span class="q-index-badge">Câu ${ex.currentIndex + 1} / ${total}</span>
                <span class="q-topic-badge">${escapeHtml(TOPIC_MAP[q.topic]?.name || q.topic)}</span>
              </div>
              <button class="bookmark-btn ${isFlagged ? "active" : ""}" id="btn-exam-flag">
                <svg viewBox="0 0 24 24" fill="${isFlagged ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
                  <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>
                </svg>
                <span>${isFlagged ? "Đã gắn cờ" : "Cờ xem lại"}</span>
              </button>
            </div>

            <h2 class="question-stem">${escapeHtml(q.question)}</h2>

            <div class="options-list">
              ${options
                .map((opt) => {
                  const selected = chosenOrig === opt.origKey;
                  return `
                    <button class="option-btn ${selected ? "selected" : ""}" data-orig="${opt.origKey}">
                      <span class="option-letter">${opt.displayKey}</span>
                      <span class="option-text">${escapeHtml(opt.text)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>

            <div class="question-footer">
              <button class="btn-secondary" id="btn-exam-prev" ${ex.currentIndex === 0 ? "disabled" : ""}>← Câu trước</button>
              <button class="btn-primary" id="btn-exam-next" ${ex.currentIndex === total - 1 ? "disabled" : ""}>Câu tiếp →</button>
            </div>

            <div class="shortcut-hint">
              <span>Phím tắt:</span>
              <span class="kbd">A</span>-<span class="kbd">D</span> hoặc <span class="kbd">1</span>-<span class="kbd">4</span> chọn ·
              <span class="kbd">←</span> <span class="kbd">→</span> chuyển câu ·
              <span class="kbd">F</span> gắn cờ
            </div>
          </article>

          <aside class="card sidebar-card">
            <div class="sidebar-title">
              <span>Phiếu trả lời</span>
              <span>${answeredCount}/${total}</span>
            </div>
            <div class="progress-bar-track">
              <div class="progress-fill-blue" style="width:${pctDone}%"></div>
            </div>
            <div class="palette-grid" id="exam-palette">
              ${ex.questionIds
                .map((id, idx) => {
                  const classes = ["palette-item"];
                  if (idx === ex.currentIndex) classes.push("current");
                  if (ex.answers[id]) classes.push("answered");
                  if (ex.flags[id]) classes.push("flagged");
                  return `<button class="${classes.join(" ")}" data-exam-idx="${idx}">${idx + 1}</button>`;
                })
                .join("")}
            </div>
            <div class="palette-legend">
              <span class="legend-item"><span class="legend-swatch" style="background:var(--blue-600);border-color:var(--blue-600)"></span>Đã chọn</span>
              <span class="legend-item"><span class="legend-swatch" style="background:var(--amber-600);border-color:var(--amber-600);border-radius:50%"></span>Gắn cờ</span>
            </div>
          </aside>
        </div>
      `;

      main.querySelectorAll(".option-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          ex.answers[qId] = btn.dataset.orig;
          renderExamMode();
        });
      });

      document.getElementById("btn-exam-flag").addEventListener("click", () => {
        if (ex.flags[qId]) delete ex.flags[qId];
        else ex.flags[qId] = true;
        renderExamMode();
      });

      document.getElementById("btn-exam-prev").addEventListener("click", () => {
        if (ex.currentIndex > 0) {
          ex.currentIndex--;
          renderExamMode();
        }
      });

      document.getElementById("btn-exam-next").addEventListener("click", () => {
        if (ex.currentIndex < total - 1) {
          ex.currentIndex++;
          renderExamMode();
        }
      });

      main.querySelectorAll("[data-exam-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          ex.currentIndex = Number(btn.dataset.examIdx);
          renderExamMode();
        });
      });

      syncPaletteScroll("exam-palette", prevExamPaletteScroll);

      document.getElementById("btn-submit-exam").addEventListener("click", () => {
        const unanswered = total - answeredCount;
        const msg =
          unanswered > 0
            ? `Bạn vẫn còn ${unanswered} câu chưa chọn đáp án. Bạn chắc chắn muốn nộp bài ngay?`
            : `Bạn đã trả lời đủ ${total}/${total} câu. Nộp bài và xem kết quả ngay?`;
        showConfirmModal("Nộp bài thi thử", msg, "Nộp bài", () => {
          closeConfirmModal();
          submitExam(false);
        });
      });

      document.getElementById("btn-quit-exam").addEventListener("click", () => {
        showConfirmModal(
          "Thoát khỏi bài thi?",
          "Tiến trình bài thi hiện tại sẽ không được lưu nếu bạn thoát.",
          "Thoát",
          () => {
            closeConfirmModal();
            stopExamTimer();
            ex.phase = "setup";
            renderExamMode();
          }
        );
      });
      return;
    }

    // Results Phase
    const total = ex.questionIds.length;
    let correct = 0;
    const topicStats = {};
    for (const t of TOPICS) {
      topicStats[t.id] = { name: t.name, total: 0, correct: 0 };
    }

    ex.questionIds.forEach((id) => {
      const q = getQuestionById(id);
      const isOk = ex.answers[id] === q.answer;
      if (isOk) correct++;
      if (topicStats[q.topic]) {
        topicStats[q.topic].total++;
        if (isOk) topicStats[q.topic].correct++;
      }
    });

    const pct = Math.round((correct / total) * 100);
    const scale10 = ((correct / total) * 10).toFixed(1);
    const verdict =
      pct >= 85
        ? "Xuất sắc! Bạn đã nắm rất vững kiến thức NKTY."
        : pct >= 65
        ? "Khá tốt! Hãy ôn kỹ thêm các câu làm sai bên dưới."
        : "Cần củng cố thêm! Nên luyện tập lại các chuyên đề điểm thấp.";

    const filteredReview = ex.questionIds.filter((id) => {
      const q = getQuestionById(id);
      const isOk = ex.answers[id] === q.answer;
      if (ex.reviewFilter === "wrong") return !isOk;
      if (ex.reviewFilter === "correct") return isOk;
      if (ex.reviewFilter === "flagged") return !!ex.flags[id];
      return true;
    });

    main.innerHTML = `
      <section class="card results-header-card">
        <div class="score-circle" style="--pct:${pct}">
          <div class="score-circle-inner">
            <strong>${scale10}</strong>
            <span>${correct}/${total} (${pct}%)</span>
          </div>
        </div>
        <div>
          <span class="q-topic-badge" style="margin-bottom:8px;display:inline-block;">Kết quả bài thi</span>
          <h2 style="margin:0 0 6px;color:var(--navy-900);">${escapeHtml(verdict)}</h2>
          <p style="margin:0 0 14px;color:var(--text-muted);font-size:0.9rem;">
            Thời gian hoàn thành: <strong>${formatTime(ex.elapsedSeconds)}</strong> · Đúng <strong>${correct}</strong> · Sai/Bỏ trống <strong>${total - correct}</strong>
          </p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn-primary" id="btn-new-exam">Tạo đề thi mới</button>
            ${
              total - correct > 0
                ? `<button class="btn-secondary" id="btn-review-wrong-in-practice">Luyện lại các câu sai</button>`
                : ""
            }
          </div>
        </div>
      </section>

      <section class="card topic-breakdown">
        <div class="sidebar-title"><span>Phân tích theo chuyên đề</span></div>
        ${Object.values(topicStats)
          .filter((s) => s.total > 0)
          .map((s) => {
            const tp = Math.round((s.correct / s.total) * 100);
            return `
              <div class="topic-row">
                <span style="font-weight:600;color:var(--navy-900);">${escapeHtml(s.name)}</span>
                <div class="topic-bar-track"><div class="topic-bar-fill" style="width:${tp}%"></div></div>
                <span style="text-align:right;font-weight:700;color:var(--blue-700);">${s.correct}/${s.total} (${tp}%)</span>
              </div>
            `;
          })
          .join("")}
      </section>

      <div class="card toolbar-card">
        <div class="chip-row">
          <span class="chip-label">Xem chi tiết:</span>
          <button class="filter-chip ${ex.reviewFilter === "all" ? "active" : ""}" data-rfilter="all">Tất cả (${total})</button>
          <button class="filter-chip ${ex.reviewFilter === "wrong" ? "active" : ""}" data-rfilter="wrong">Sai / Chưa làm (${total - correct})</button>
          <button class="filter-chip ${ex.reviewFilter === "correct" ? "active" : ""}" data-rfilter="correct">Đúng (${correct})</button>
          <button class="filter-chip ${ex.reviewFilter === "flagged" ? "active" : ""}" data-rfilter="flagged">Gắn cờ (${Object.keys(ex.flags).length})</button>
        </div>
      </div>

      <div class="review-list">
        ${filteredReview
          .map((id) => {
            const q = getQuestionById(id);
            const origPos = ex.questionIds.indexOf(id) + 1;
            const chosen = ex.answers[id];
            const isOk = chosen === q.answer;
            const opts = getOrderedOptions(q, ex.optionOrders, ex.shuffleOptions);
            return `
              <article class="card bank-item">
                <div class="question-meta">
                  <div class="meta-badges">
                    <span class="q-index-badge">Câu ${origPos}</span>
                    <span class="q-source-badge">Đề cương #${q.id}</span>
                    <span class="q-topic-badge">${escapeHtml(TOPIC_MAP[q.topic]?.short || q.topic)}</span>
                  </div>
                  <span style="font-weight:700;font-size:0.85rem;color:${isOk ? "var(--green-700)" : "var(--red-700)"};">
                    ${isOk ? "✓ Trả lời đúng" : chosen ? "✕ Trả lời sai" : "○ Chưa chọn đáp án"}
                  </span>
                </div>
                <h3 class="question-stem" style="font-size:1.05rem;">${escapeHtml(q.question)}</h3>
                <p class="question-vi" style="margin-bottom:12px;">${escapeHtml(q.viQuestion)}</p>
                <div class="options-list">
                  ${opts
                    .map((o) => {
                      let c = "option-btn";
                      let icon = "";
                      if (o.origKey === q.answer) {
                        c += " correct";
                        icon = "✓";
                      } else if (o.origKey === chosen) {
                        c += " wrong";
                        icon = "✕";
                      }
                      return `
                        <button class="${c}" disabled>
                          <span class="option-letter">${o.displayKey}</span>
                          <span class="option-text">${escapeHtml(o.text)}</span>
                          ${icon ? `<span class="option-status-icon">${icon}</span>` : ""}
                        </button>
                      `;
                    })
                    .join("")}
                </div>
                <div class="feedback-body" style="margin-top:12px;border-radius:10px;border:1px solid var(--border);">
                  <strong>Giải thích:</strong> ${escapeHtml(q.explanation)}
                  ${q.warning ? `<div class="warning-note">⚠ ${escapeHtml(q.warning)}</div>` : ""}
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    `;

    document.getElementById("btn-new-exam").addEventListener("click", () => {
      ex.phase = "setup";
      renderExamMode();
    });

    const btnPracticeWrong = document.getElementById("btn-review-wrong-in-practice");
    if (btnPracticeWrong) {
      btnPracticeWrong.addEventListener("click", () => {
        state.practice.topic = "all";
        state.practice.status = "wrong";
        state.practice.currentIndex = 0;
        setMode("practice");
      });
    }

    main.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ex.reviewFilter = btn.dataset.rfilter;
        renderExamMode();
      });
    });
  }

  // --------------------------------------------------------------------------
  // FLASHCARD MODE
  // --------------------------------------------------------------------------

  function getFilteredFlashcards() {
    const fc = state.flashcard;
    return fc.orderIds
      .map(getQuestionById)
      .filter(Boolean)
      .filter((q) => (fc.topic === "all" ? true : q.topic === fc.topic))
      .filter((q) => {
        if (fc.filterMode === "review") return state.progress.flashKnown[q.id] !== "known";
        if (fc.filterMode === "bookmarked") return !!state.progress.bookmarks[q.id];
        return true;
      });
  }

  function renderFlashcardMode() {
    const main = document.getElementById("main-content");
    const fc = state.flashcard;
    const list = getFilteredFlashcards();
    const knownCount = QUESTIONS.filter((q) => state.progress.flashKnown[q.id] === "known").length;

    const toolbarHtml = `
      <section class="card toolbar-card">
        <div class="toolbar-top">
          <div class="chip-row">
            <span class="chip-label">Chuyên đề:</span>
            <button class="filter-chip ${fc.topic === "all" ? "active" : ""}" data-fc-topic="all">Tất cả</button>
            ${TOPICS.map(
              (t) => `<button class="filter-chip ${fc.topic === t.id ? "active" : ""}" data-fc-topic="${t.id}">${escapeHtml(t.short)}</button>`
            ).join("")}
          </div>
          <div class="toggle-group">
            <label class="toggle-chip ${fc.shuffle ? "active" : ""}">
              <input type="checkbox" id="fc-shuffle" ${fc.shuffle ? "checked" : ""} />
              <span>Xáo thẻ</span>
            </label>
          </div>
        </div>
        <div class="chip-row" style="justify-content:space-between;">
          <div class="chip-row">
            <span class="chip-label">Lọc thẻ:</span>
            <button class="filter-chip ${fc.filterMode === "all" ? "active" : ""}" data-fc-filter="all">Tất cả</button>
            <button class="filter-chip ${fc.filterMode === "review" ? "active" : ""}" data-fc-filter="review">Chưa thuộc (${QUESTIONS.length - knownCount})</button>
            <button class="filter-chip ${fc.filterMode === "bookmarked" ? "active" : ""}" data-fc-filter="bookmarked">Đánh dấu ★</button>
          </div>
          <span style="font-size:0.84rem;font-weight:700;color:var(--blue-700);">Đã thuộc: ${knownCount}/${QUESTIONS.length}</span>
        </div>
      </section>
    `;

    if (list.length === 0) {
      main.innerHTML = `
        ${toolbarHtml}
        <div class="card empty-state">
          <h3>Không còn thẻ nào trong bộ lọc này</h3>
          <p>Tuyệt vời! Hoặc bạn có thể chuyển lại sang bộ lọc "Tất cả" để ôn lại.</p>
          <button class="btn-primary" id="fc-reset-filter">Xem tất cả thẻ</button>
        </div>
      `;
      wireFlashcardToolbar();
      document.getElementById("fc-reset-filter").addEventListener("click", () => {
        fc.topic = "all";
        fc.filterMode = "all";
        fc.currentIndex = 0;
        renderFlashcardMode();
      });
      return;
    }

    if (fc.currentIndex >= list.length) fc.currentIndex = list.length - 1;
    if (fc.currentIndex < 0) fc.currentIndex = 0;

    const q = list[fc.currentIndex];
    const isKnown = state.progress.flashKnown[q.id] === "known";

    main.innerHTML = `
      ${toolbarHtml}
      <div class="flashcard-wrap">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.88rem;color:var(--text-muted);font-weight:600;">
          <span>Thẻ ${fc.currentIndex + 1} / ${list.length} · Đề cương #${q.id}</span>
          <span>${isKnown ? "✓ Đã thuộc thẻ này" : "○ Chưa thuộc"}</span>
        </div>

        <div class="flashcard-scene">
          <div class="flashcard-3d ${fc.flipped ? "is-flipped" : ""}" id="flashcard-card">
            <div class="flashcard-face front">
              <div>
                <div class="meta-badges" style="margin-bottom:14px;">
                  <span class="q-topic-badge">${escapeHtml(TOPIC_MAP[q.topic]?.name || q.topic)}</span>
                  <span class="q-source-badge">Mặt trước · Câu hỏi</span>
                </div>
                <h2 class="question-stem" style="font-size:1.22rem;">${escapeHtml(q.question)}</h2>
                <p class="question-vi">${escapeHtml(q.viQuestion)}</p>
                ${
                  fc.showOptionsHint
                    ? `
                  <div class="fc-hints-list">
                    ${LETTERS.map((l) => `<div class="fc-hint-pill"><strong>${l}.</strong> ${escapeHtml(q.options[l])}</div>`).join("")}
                  </div>
                `
                    : ""
                }
              </div>

              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding-top:12px;border-top:1px solid var(--border);">
                <button class="btn-secondary" id="btn-fc-hint" style="padding:6px 12px;font-size:0.8rem;">
                  ${fc.showOptionsHint ? "Ẩn gợi ý A-D" : "Xem gợi ý A-D"}
                </button>
                <span style="font-size:0.82rem;color:var(--blue-600);font-weight:600;">Nhấn vào thẻ hoặc Space để lật ↻</span>
              </div>
            </div>

            <div class="flashcard-face back">
              <div>
                <div class="meta-badges" style="margin-bottom:12px;">
                  <span class="q-topic-badge">${escapeHtml(TOPIC_MAP[q.topic]?.name || q.topic)}</span>
                  <span class="q-source-badge">Mặt sau · Đáp án đúng</span>
                </div>
                <div class="fc-answer-box">
                  <div class="fc-ans-label">Đáp án chuẩn (${q.answer})</div>
                  <div class="fc-ans-text">${escapeHtml(q.options[q.answer])}</div>
                </div>
                <div class="feedback-body" style="border-radius:10px;border:1px solid var(--border);">
                  <strong>Giải thích:</strong> ${escapeHtml(q.explanation)}
                  ${q.warning ? `<div class="warning-note">⚠ ${escapeHtml(q.warning)}</div>` : ""}
                </div>
              </div>
              <span style="font-size:0.82rem;color:var(--blue-600);font-weight:600;text-align:right;">Nhấn vào thẻ để úp lại ↻</span>
            </div>
          </div>
        </div>

        <div class="fc-controls">
          <button class="btn-secondary" id="fc-prev" ${fc.currentIndex === 0 ? "disabled" : ""}>← Trước</button>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn-outline-danger" id="fc-mark-review">Cần ôn lại</button>
            <button class="btn-primary" id="fc-mark-known">Đã thuộc ✓</button>
          </div>
          <button class="btn-secondary" id="fc-next" ${fc.currentIndex === list.length - 1 ? "disabled" : ""}>Tiếp →</button>
        </div>

        <div class="shortcut-hint" style="justify-content:center;">
          <span class="kbd">Space</span> lật thẻ · <span class="kbd">←</span> <span class="kbd">→</span> chuyển thẻ
        </div>
      </div>
    `;

    wireFlashcardToolbar();

    document.getElementById("flashcard-card").addEventListener("click", (e) => {
      if (e.target.closest("#btn-fc-hint")) return;
      fc.flipped = !fc.flipped;
      document.getElementById("flashcard-card").classList.toggle("is-flipped", fc.flipped);
    });

    document.getElementById("btn-fc-hint").addEventListener("click", (e) => {
      e.stopPropagation();
      fc.showOptionsHint = !fc.showOptionsHint;
      renderFlashcardMode();
    });

    document.getElementById("fc-prev").addEventListener("click", () => {
      if (fc.currentIndex > 0) {
        fc.currentIndex--;
        fc.flipped = false;
        renderFlashcardMode();
      }
    });

    document.getElementById("fc-next").addEventListener("click", () => {
      if (fc.currentIndex < list.length - 1) {
        fc.currentIndex++;
        fc.flipped = false;
        renderFlashcardMode();
      }
    });

    document.getElementById("fc-mark-review").addEventListener("click", () => {
      state.progress.flashKnown[q.id] = "review";
      saveProgress();
      fc.flipped = false;
      if (fc.currentIndex < list.length - 1) fc.currentIndex++;
      renderFlashcardMode();
    });

    document.getElementById("fc-mark-known").addEventListener("click", () => {
      state.progress.flashKnown[q.id] = "known";
      saveProgress();
      fc.flipped = false;
      if (fc.filterMode !== "review" && fc.currentIndex < list.length - 1) {
        fc.currentIndex++;
      }
      renderFlashcardMode();
    });
  }

  function wireFlashcardToolbar() {
    const main = document.getElementById("main-content");
    const fc = state.flashcard;
    main.querySelectorAll("[data-fc-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fc.topic = btn.dataset.fcTopic;
        fc.currentIndex = 0;
        fc.flipped = false;
        renderFlashcardMode();
      });
    });

    main.querySelectorAll("[data-fc-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fc.filterMode = btn.dataset.fcFilter;
        fc.currentIndex = 0;
        fc.flipped = false;
        renderFlashcardMode();
      });
    });

    const shuffleEl = document.getElementById("fc-shuffle");
    if (shuffleEl) {
      shuffleEl.addEventListener("change", (e) => {
        fc.shuffle = e.target.checked;
        fc.orderIds = e.target.checked
          ? shuffleArray(QUESTIONS.map((q) => q.id))
          : QUESTIONS.map((q) => q.id);
        fc.currentIndex = 0;
        fc.flipped = false;
        renderFlashcardMode();
      });
    }
  }

  // --------------------------------------------------------------------------
  // QUESTION BANK MODE (All 86 Questions Reference)
  // --------------------------------------------------------------------------

  function renderBankShell() {
    const main = document.getElementById("main-content");
    const b = state.bank;

    main.innerHTML = `
      <section class="card toolbar-card">
        <div class="toolbar-top">
          <div class="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
            </svg>
            <input type="text" id="bank-search" placeholder="Tra cứu nhanh trong 86 câu hỏi..." value="${escapeHtml(b.search)}" />
          </div>
          <div class="toggle-group">
            <label class="toggle-chip ${b.showAnswers ? "active" : ""}">
              <input type="checkbox" id="bank-show-ans" ${b.showAnswers ? "checked" : ""} />
              <span>Hiện đáp án</span>
            </label>
            <label class="toggle-chip ${b.showExplanations ? "active" : ""}">
              <input type="checkbox" id="bank-show-exp" ${b.showExplanations ? "checked" : ""} />
              <span>Hiện giải thích</span>
            </label>
            <button class="btn-secondary" id="btn-print-bank">In / Lưu PDF</button>
          </div>
        </div>
        <div class="chip-row" id="bank-topic-chips">
          <span class="chip-label">Chuyên đề:</span>
          <button class="filter-chip ${b.topic === "all" ? "active" : ""}" data-bank-topic="all">Tất cả (${QUESTIONS.length})</button>
          ${TOPICS.map((t) => {
            const cnt = QUESTIONS.filter((q) => q.topic === t.id).length;
            return `<button class="filter-chip ${b.topic === t.id ? "active" : ""}" data-bank-topic="${t.id}">${escapeHtml(t.short)} (${cnt})</button>`;
          }).join("")}
        </div>
      </section>

      <div id="bank-list-container"></div>
    `;

    document.getElementById("bank-search").addEventListener("input", (e) => {
      state.bank.search = e.target.value;
      renderBankList();
    });

    document.getElementById("bank-show-ans").addEventListener("change", (e) => {
      state.bank.showAnswers = e.target.checked;
      e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      renderBankList();
    });

    document.getElementById("bank-show-exp").addEventListener("change", (e) => {
      state.bank.showExplanations = e.target.checked;
      e.target.closest(".toggle-chip").classList.toggle("active", e.target.checked);
      renderBankList();
    });

    document.getElementById("btn-print-bank").addEventListener("click", () => {
      window.print();
    });

    document.querySelectorAll("[data-bank-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.bank.topic = btn.dataset.bankTopic;
        renderBankShell();
      });
    });

    renderBankList();
  }

  function renderBankList() {
    const container = document.getElementById("bank-list-container");
    if (!container) return;
    const b = state.bank;

    const list = QUESTIONS.filter((q) =>
      b.topic === "all" ? true : q.topic === b.topic
    ).filter((q) => matchesSearch(q, b.search));

    if (list.length === 0) {
      container.innerHTML = `
        <div class="card empty-state">
          <h3>Không tìm thấy câu hỏi nào</h3>
          <p>Thử từ khóa khác hoặc chọn "Tất cả" chuyên đề.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div style="margin-bottom:12px;font-size:0.85rem;color:var(--text-muted);font-weight:600;">
        Đang hiển thị ${list.length} / ${QUESTIONS.length} câu hỏi
      </div>
      <div class="bank-list">
        ${list
          .map((q) => {
            return `
              <article class="card bank-item">
                <div class="question-meta" style="margin-bottom:10px;padding-bottom:10px;">
                  <div class="meta-badges">
                    <span class="q-index-badge">Câu ${q.id}</span>
                    ${q.sourceNum !== `Question ${q.id}` ? `<span class="q-source-badge">${escapeHtml(q.sourceNum)}</span>` : ""}
                    <span class="q-topic-badge">${escapeHtml(TOPIC_MAP[q.topic]?.name || q.topic)}</span>
                  </div>
                  ${
                    b.showAnswers
                      ? `<span style="font-size:0.83rem;font-weight:700;color:var(--blue-700);">Đáp án: ${q.answer}</span>`
                      : ""
                  }
                </div>

                <h3 class="question-stem" style="font-size:1.05rem;">${escapeHtml(q.question)}</h3>
                <p style="margin:4px 0 0;font-size:0.88rem;color:var(--text-muted);">${escapeHtml(q.viQuestion)}</p>

                <div class="bank-options-grid">
                  ${LETTERS.map((l) => {
                    const isAns = b.showAnswers && l === q.answer;
                    return `
                      <div class="bank-opt ${isAns ? "is-answer" : ""}">
                        <span><strong>${l}.</strong></span>
                        <span>${escapeHtml(q.options[l])}${isAns ? " ✓" : ""}</span>
                      </div>
                    `;
                  }).join("")}
                </div>

                ${
                  b.showExplanations
                    ? `
                  <div class="feedback-body" style="margin-top:12px;border-radius:9px;border:1px solid var(--border);font-size:0.86rem;">
                    <strong>Giải thích:</strong> ${escapeHtml(q.explanation)}
                    ${q.warning ? `<div class="warning-note">⚠ ${escapeHtml(q.warning)}</div>` : ""}
                  </div>
                `
                    : ""
                }
              </article>
            `;
          })
          .join("")}
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // Root Render & Global Events
  // --------------------------------------------------------------------------

  function render() {
    updateGlobalMasteryPill();
    if (state.mode === "practice") renderPracticeShell();
    else if (state.mode === "exam") renderExamMode();
    else if (state.mode === "flashcard") renderFlashcardMode();
    else if (state.mode === "bank") renderBankShell();
  }

  function handleKeyboardShortcuts(e) {
    const modalOpen = !document.getElementById("confirm-modal").classList.contains("hidden");
    if (modalOpen) {
      if (e.key === "Escape") closeConfirmModal();
      return;
    }

    const activeTag = document.activeElement?.tagName;
    if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT") {
      return;
    }

    const keyLower = e.key.toLowerCase();

    if (state.mode === "practice") {
      const list = getFilteredPracticeQuestions();
      if (!list.length) return;
      const q = list[state.practice.currentIndex];
      if (!q) return;

      const optIndexMap = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
      if (keyLower in optIndexMap && !state.progress.practiceAnswers[q.id]) {
        const opts = getOrderedOptions(q, state.practice.optionOrders, state.practice.shuffleOptions);
        const picked = opts[optIndexMap[keyLower]];
        if (picked) {
          state.progress.practiceAnswers[q.id] = picked.origKey;
          saveProgress();
          renderPracticeWorkspace();
          updateStatusCountsInToolbar();
        }
      } else if (e.key === "ArrowLeft" && state.practice.currentIndex > 0) {
        e.preventDefault();
        state.practice.currentIndex--;
        renderPracticeWorkspace();
      } else if (e.key === "ArrowRight" && state.practice.currentIndex < list.length - 1) {
        e.preventDefault();
        state.practice.currentIndex++;
        renderPracticeWorkspace();
      } else if (keyLower === "s") {
        if (state.progress.bookmarks[q.id]) delete state.progress.bookmarks[q.id];
        else state.progress.bookmarks[q.id] = true;
        saveProgress();
        renderPracticeWorkspace();
        updateStatusCountsInToolbar();
      } else if (keyLower === "r" && state.progress.practiceAnswers[q.id]) {
        delete state.progress.practiceAnswers[q.id];
        saveProgress();
        renderPracticeWorkspace();
        updateStatusCountsInToolbar();
      }
    } else if (state.mode === "exam" && state.exam.phase === "active") {
      const ex = state.exam;
      const qId = ex.questionIds[ex.currentIndex];
      const q = getQuestionById(qId);
      if (!q) return;

      const optIndexMap = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
      if (keyLower in optIndexMap) {
        const opts = getOrderedOptions(q, ex.optionOrders, ex.shuffleOptions);
        const picked = opts[optIndexMap[keyLower]];
        if (picked) {
          ex.answers[qId] = picked.origKey;
          renderExamMode();
        }
      } else if (e.key === "ArrowLeft" && ex.currentIndex > 0) {
        e.preventDefault();
        ex.currentIndex--;
        renderExamMode();
      } else if (e.key === "ArrowRight" && ex.currentIndex < ex.questionIds.length - 1) {
        e.preventDefault();
        ex.currentIndex++;
        renderExamMode();
      } else if (keyLower === "f") {
        if (ex.flags[qId]) delete ex.flags[qId];
        else ex.flags[qId] = true;
        renderExamMode();
      }
    } else if (state.mode === "flashcard") {
      const list = getFilteredFlashcards();
      if (!list.length) return;
      const fc = state.flashcard;

      if (e.key === " ") {
        e.preventDefault();
        fc.flipped = !fc.flipped;
        const card = document.getElementById("flashcard-card");
        if (card) card.classList.toggle("is-flipped", fc.flipped);
      } else if (e.key === "ArrowLeft" && fc.currentIndex > 0) {
        e.preventDefault();
        fc.currentIndex--;
        fc.flipped = false;
        renderFlashcardMode();
      } else if (e.key === "ArrowRight" && fc.currentIndex < list.length - 1) {
        e.preventDefault();
        fc.currentIndex++;
        fc.flipped = false;
        renderFlashcardMode();
      }
    }
  }

  function init() {
    document.querySelectorAll(".mode-tab").forEach((btn) => {
      btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });

    document.getElementById("btn-open-reset").addEventListener("click", () => {
      showConfirmModal(
        "Đặt lại toàn bộ tiến độ?",
        "Tất cả đáp án đã chọn, đánh dấu sao, trạng thái Flashcard và lịch sử thi thử sẽ được xóa để làm lại từ đầu.",
        "Đặt lại ngay",
        () => {
          closeConfirmModal();
          state.progress = defaultProgress();
          saveProgress();
          render();
        }
      );
    });

    document.getElementById("modal-cancel").addEventListener("click", closeConfirmModal);
    document.getElementById("confirm-modal").addEventListener("click", (e) => {
      if (e.target.id === "confirm-modal") closeConfirmModal();
    });
    document.getElementById("modal-confirm").addEventListener("click", () => {
      if (typeof modalConfirmHandler === "function") {
        modalConfirmHandler();
      }
    });

    document.addEventListener("keydown", handleKeyboardShortcuts);
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
