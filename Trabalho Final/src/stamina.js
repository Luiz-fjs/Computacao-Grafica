// ==================================================
// STAMINA (barra do roletão)
// Cada time tem 3 divisões. Cada roletão gasta uma divisão inteira, e as
// divisões recarregam em sequência: uma divisão vazia leva 10 s para encher.
// O valor é contínuo (0..3) para a barra mostrar o enchimento gradual.
// ==================================================

export const STAMINA = {
    segments: 3,
    secondsPerSegment: 10,
};

const teams = ["red", "blue"];
const stamina = { red: STAMINA.segments, blue: STAMINA.segments };
const infinite = { red: false, blue: false }; // power-up verde "estamina infinita"

// ---------- DOM ----------

const bars = {};

function createBar(team, label, keyHint) {
    const bar = document.createElement("div");
    bar.className = `stamina-bar ${team}`;
    bar.innerHTML = `
        <div class="stamina-effects"></div>
        <div class="stamina-label">${label} <kbd>${keyHint}</kbd></div>
        <div class="stamina-segments"></div>
    `;
    const segmentsBox = bar.querySelector(".stamina-segments");
    const fills = [];
    for (let i = 0; i < STAMINA.segments; i++) {
        const segment = document.createElement("div");
        segment.className = "stamina-segment";
        const fill = document.createElement("div");
        fill.className = "stamina-fill";
        segment.appendChild(fill);
        segmentsBox.appendChild(segment);
        fills.push(fill);
    }
    document.body.appendChild(bar);
    bars[team] = { bar, fills, effects: bar.querySelector(".stamina-effects") };
}

export function createStaminaBars({ label, keys }) {
    teams.forEach((team) => createBar(team, label, keys[team]));
    render();
}

function render() {
    for (const team of teams) {
        bars[team].fills.forEach((fill, i) => {
            const amount = infinite[team] ? 1 : Math.min(Math.max(stamina[team] - i, 0), 1);
            fill.style.width = `${amount * 100}%`;
            fill.classList.toggle("ready", amount >= 1);
        });
    }
}

// Cada barra fica no canto inferior do lado do campo que o time defende.
export function setStaminaSides(half) {
    const redSide = half === 1 ? "left" : "right";
    const blueSide = half === 1 ? "right" : "left";
    bars.red.bar.dataset.side = redSide;
    bars.blue.bar.dataset.side = blueSide;
}

// Roletão indisponível (power-up 2D): barras em cinza
export function setStaminaDisabled(disabled) {
    teams.forEach((team) => bars[team].bar.classList.toggle("disabled", disabled));
}

export function setTeamEffectChips(team, html) {
    if (bars[team].effects.innerHTML !== html) bars[team].effects.innerHTML = html;
}

export function setInfiniteStamina(team, on) {
    infinite[team] = on;
    bars[team].bar.classList.toggle("infinite", on);
    render();
}

// ---------- lógica ----------

export function regenerateStamina(dt) {
    const rate = 1 / STAMINA.secondsPerSegment;
    for (const team of teams) {
        stamina[team] = Math.min(STAMINA.segments, stamina[team] + rate * dt);
    }
    render();
}

// Gasta uma divisão cheia; retorna false se não há divisão completa
export function trySpendStamina(team) {
    if (infinite[team]) return true;
    if (stamina[team] < 1) return false;
    stamina[team] -= 1;
    render();
    return true;
}

export function resetStamina() {
    teams.forEach((team) => { stamina[team] = STAMINA.segments; });
    render();
}

export function getStamina(team) {
    return stamina[team];
}
