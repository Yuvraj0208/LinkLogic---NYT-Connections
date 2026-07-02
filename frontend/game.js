/* Link Logic — game + solver UI. All rules are enforced server-side;
   this file only renders state and calls the API. */

const $ = (sel) => document.querySelector(sel);

const state = {
  username: "",
  puzzle: null,        // {puzzle_id, nyt_number, puzzle_date, words}
  sessionId: null,
  remaining: [],       // words still on the board
  selected: new Set(),
  mistakes: 0,
  solved: [],          // [{name, difficulty, words}]
  gameOver: false,
};

/* ------------------------------ helpers ------------------------------ */

async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || `Request failed (${res.status})`);
  return body;
}

function esc(s) {
  const div = document.createElement("div");
  div.textContent = String(s);
  return div.innerHTML;
}

let toastTimer = null;
function toast(msg, ms = 1800) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

function htmlTable(headers, rowsHtml) {
  if (!rowsHtml.length) return `<p class="muted">No matches found in the archive.</p>`;
  return `<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
          <tbody>${rowsHtml.join("")}</tbody></table>`;
}

const colorBadge = (difficulty, color) =>
  `<span class="badge diff-${difficulty}">${esc(color || "")}</span>`;

/* ------------------------------ tabs ------------------------------ */

document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ["game", "solver", "stats"].forEach((name) =>
      $(`#screen-${name}`).classList.toggle("hidden", name !== btn.dataset.tab)
    );
    $("#screen-start").classList.add("hidden");
    if (btn.dataset.tab === "stats") loadStats();
  })
);

/* ------------------------------ start ------------------------------ */

async function init() {
  try {
    const meta = await api("/api/meta");
    $("#meta-line").textContent =
      `${meta.puzzle_count} puzzles in the database, ` +
      `${meta.first_date} to ${meta.last_date}.`;
    $("#pick-date").min = meta.first_date;
    $("#pick-date").max = meta.last_date;
    $("#pick-date").value = meta.last_date;
  } catch (err) {
    $("#start-error").textContent = "API not reachable: " + err.message;
  }
}

async function startGame(fetchPuzzle) {
  const username = $("#username").value.trim();
  $("#start-error").textContent = "";
  if (!username) {
    $("#start-error").textContent = "Enter a player name first.";
    return;
  }
  try {
    const puzzle = await fetchPuzzle();
    const session = await api("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, puzzle_id: puzzle.puzzle_id }),
    });
    Object.assign(state, {
      username,
      puzzle,
      sessionId: session.session_id,
      remaining: [...puzzle.words],
      selected: new Set(),
      mistakes: 0,
      solved: [],
      gameOver: false,
    });
    $("#screen-start").classList.add("hidden");
    $("#tabs").classList.remove("hidden");
    $("#screen-game").classList.remove("hidden");
    $("#endcard").classList.add("hidden");
    $("#endcard").innerHTML = "";
    $("#puzzle-info").textContent =
      `Puzzle #${puzzle.nyt_number} · ${puzzle.puzzle_date} · playing as ${username}`;
    renderAll();
  } catch (err) {
    $("#start-error").textContent = err.message;
  }
}

$("#btn-random").addEventListener("click", () =>
  startGame(() => api("/api/puzzle/random"))
);
$("#btn-bydate").addEventListener("click", () =>
  startGame(() => api(`/api/puzzle/by-date/${$("#pick-date").value}`))
);

/* ------------------------------ board ------------------------------ */

function renderAll() {
  renderSolved();
  renderGrid();
  renderDots();
}

function renderSolved() {
  $("#solved-groups").innerHTML = state.solved
    .map(
      (g) => `<div class="group-bar diff-${g.difficulty}">
                <div class="g-name">${esc(g.name)}</div>
                <div class="g-words">${g.words.map(esc).join(", ")}</div>
              </div>`
    )
    .join("");
}

function renderGrid() {
  const grid = $("#grid");
  grid.innerHTML = "";
  state.remaining.forEach((word) => {
    const tile = document.createElement("button");
    tile.className = "tile" + (word.length > 7 ? " len-long" : "");
    tile.textContent = word;
    if (state.selected.has(word)) tile.classList.add("selected");
    tile.addEventListener("click", () => {
      if (state.gameOver) return;
      if (state.selected.has(word)) state.selected.delete(word);
      else if (state.selected.size < 4) state.selected.add(word);
      renderGrid();
    });
    grid.appendChild(tile);
  });
  $("#btn-submit").disabled = state.selected.size !== 4 || state.gameOver;
}

function renderDots() {
  $("#dots").textContent = "●".repeat(4 - state.mistakes) || "—";
}

function shakeSelected() {
  document.querySelectorAll(".tile.selected").forEach((t) => t.classList.add("shake"));
  setTimeout(
    () => document.querySelectorAll(".tile.shake").forEach((t) => t.classList.remove("shake")),
    400
  );
}

$("#btn-shuffle").addEventListener("click", () => {
  for (let i = state.remaining.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [state.remaining[i], state.remaining[j]] = [state.remaining[j], state.remaining[i]];
  }
  renderGrid();
});

$("#btn-deselect").addEventListener("click", () => {
  state.selected.clear();
  renderGrid();
});

/* ------------------------------ guessing ------------------------------ */

$("#btn-submit").addEventListener("click", async () => {
  if (state.selected.size !== 4 || state.gameOver) return;
  $("#btn-submit").disabled = true;
  try {
    const result = await api("/api/guess", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: state.sessionId, words: [...state.selected] }),
    });
    handleGuessResult(result);
  } catch (err) {
    toast(err.message);
    renderGrid();
  }
});

function handleGuessResult(result) {
  if (result.duplicate) {
    toast("Already guessed!");
    renderGrid();
    return;
  }

  if (result.correct) {
    state.solved.push(result.category);
    state.remaining = state.remaining.filter((w) => !result.category.words.includes(w));
    state.selected.clear();
    renderAll();
    if (result.game_over && result.won) endGame(true);
    return;
  }

  // wrong guess
  state.mistakes = result.mistakes;
  renderDots();
  shakeSelected();
  if (result.one_away) toast("One away!");

  if (result.game_over && !result.won) {
    // reveal the groups the player did not find
    const found = new Set(state.solved.map((g) => g.name));
    (result.solution || []).forEach((g) => {
      if (!found.has(g.name)) state.solved.push(g);
    });
    state.remaining = [];
    state.selected.clear();
    renderAll();
    endGame(false);
  } else {
    setTimeout(renderGrid, 400);
  }
}

function endGame(won) {
  state.gameOver = true;
  const card = $("#endcard");
  card.classList.remove("hidden");
  card.innerHTML = `
    <h3>${won ? "You got it!" : "Next time!"}</h3>
    <p class="muted">${won
      ? `Solved with ${state.mistakes} mistake${state.mistakes === 1 ? "" : "s"}.`
      : "The full solution is shown above."}</p>
    <button id="btn-again" class="primary">Play another puzzle</button>`;
  $("#btn-again").addEventListener("click", () => {
    $("#screen-game").classList.add("hidden");
    $("#tabs").classList.add("hidden");
    $("#screen-start").classList.remove("hidden");
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelector('.tab[data-tab="game"]').classList.add("active");
    $("#screen-solver").classList.add("hidden");
    $("#screen-stats").classList.add("hidden");
  });
}

/* ------------------------------ solver ------------------------------ */

function requirePuzzle() {
  if (!state.puzzle) {
    toast("Start a game first - the grid signals need a current puzzle.");
    return false;
  }
  return true;
}

function showSolverResult(title, html) {
  $("#solver-results").innerHTML = `<h4>${esc(title)}</h4>${html}`;
}

$("#btn-word-history").addEventListener("click", async () => {
  const word = $("#solver-word").value.trim();
  if (!word) return;
  const rows = await api(`/api/solver/word-history?word=${encodeURIComponent(word)}`);
  showSolverResult(
    `History of "${word.toUpperCase()}" (${rows.length} appearances)`,
    htmlTable(
      ["Date", "Puzzle #", "Category", "Color"],
      rows.map(
        (r) => `<tr><td>${esc(r.puzzle_date)}</td><td>${esc(r.nyt_number)}</td>
                <td>${esc(r.category)}</td><td>${colorBadge(r.difficulty, r.color)}</td></tr>`
      )
    )
  );
});

$("#btn-candidates").addEventListener("click", async () => {
  if (!requirePuzzle()) return;
  const rows = await api(`/api/solver/candidates?puzzle_id=${state.puzzle.puzzle_id}`);
  showSolverResult(
    "Past categories overlapping this grid (2+ words)",
    htmlTable(
      ["Past category", "Seen on", "Matches", "Matched words"],
      rows.map(
        (r) => `<tr><td>${esc(r.past_category)}</td><td>${esc(r.seen_on)}</td>
                <td>${esc(r.grid_words_matched)}</td><td>${r.matched_words.map(esc).join(", ")}</td></tr>`
      )
    )
  );
});

$("#btn-pairs").addEventListener("click", async () => {
  if (!requirePuzzle()) return;
  const rows = await api(`/api/solver/co-occurrence?puzzle_id=${state.puzzle.puzzle_id}`);
  showSolverResult(
    "Grid word pairs that shared a category before",
    htmlTable(
      ["Word A", "Word B", "Times grouped together"],
      rows.map(
        (r) => `<tr><td>${esc(r.word_a)}</td><td>${esc(r.word_b)}</td>
                <td>${esc(r.times_grouped)}</td></tr>`
      )
    )
  );
});

$("#btn-traps").addEventListener("click", async () => {
  if (!requirePuzzle()) return;
  const rows = await api(`/api/solver/trap-words?puzzle_id=${state.puzzle.puzzle_id}`);
  showSolverResult(
    "Most ambiguous words on this grid (likely traps)",
    htmlTable(
      ["Rank", "Word", "Past appearances", "Distinct themes"],
      rows.map(
        (r) => `<tr><td>${esc(r.trap_rank)}</td><td>${esc(r.word_text)}</td>
                <td>${esc(r.past_appearances)}</td><td>${esc(r.distinct_themes)}</td></tr>`
      )
    )
  );
});

$("#btn-theme").addEventListener("click", async () => {
  const q = $("#solver-theme").value.trim();
  if (!q) return;
  const exclude = state.puzzle ? `&exclude_puzzle_id=${state.puzzle.puzzle_id}` : "";
  const rows = await api(`/api/solver/theme?q=${encodeURIComponent(q)}${exclude}`);
  showSolverResult(
    `Category names similar to "${q}"`,
    htmlTable(
      ["Past category", "Similarity", "Date", "Its words"],
      rows.map(
        (r) => `<tr><td>${esc(r.past_category)}</td><td>${esc(r.sim)}</td>
                <td>${esc(r.puzzle_date)}</td><td>${r.its_words.map(esc).join(", ")}</td></tr>`
      )
    )
  );
});

/* ------------------------------ stats ------------------------------ */

async function loadStats() {
  const [board, colors, hardest] = await Promise.all([
    api("/api/stats/leaderboard"),
    api("/api/stats/colors"),
    api("/api/stats/hardest"),
  ]);

  $("#stats-leaderboard").innerHTML = htmlTable(
    ["#", "Player", "Wins", "Finished", "Avg mistakes"],
    board.map(
      (r) => `<tr><td>${esc(r.player_rank)}</td><td>${esc(r.username)}</td>
              <td>${esc(r.wins)}</td><td>${esc(r.games_finished)}</td>
              <td>${esc(r.avg_mistakes ?? "-")}</td></tr>`
    )
  );

  $("#stats-colors").innerHTML = htmlTable(
    ["Color", "Times solved", "Avg guess position"],
    colors.map(
      (r) => `<tr><td>${colorBadge(r.difficulty, r.color)}</td>
              <td>${esc(r.times_solved)}</td><td>${esc(r.avg_guess_position)}</td></tr>`
    )
  );

  $("#stats-hardest").innerHTML = htmlTable(
    ["Puzzle #", "Date", "Attempts", "Avg mistakes", "Win rate %"],
    hardest.map(
      (r) => `<tr><td>${esc(r.nyt_number)}</td><td>${esc(r.puzzle_date)}</td>
              <td>${esc(r.attempts)}</td><td>${esc(r.avg_mistakes ?? "-")}</td>
              <td>${esc(r.win_rate_pct ?? "-")}</td></tr>`
    )
  );
}

init();
