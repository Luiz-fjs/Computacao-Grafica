import { TABLE, ROD_LINES } from "./table.js";
import { createPowerUp, updatePowerUp, POWER_UP_TYPES } from "./powerup.js";

// ==================================================
// POWER-UP SYSTEM (sorteio no campo, coleta e efeitos ativos)
// Só cuida do estado: quem aplica o efeito na cena é o main.js, olhando
// para isActive() a cada frame.
//
// Regras:
//   - um item por vez no campo, novo sorteio a cada 12–18 s de bola rolando
//   - quem pega = último time que encostou na bola (sem dono, a bola passa)
//   - pegar o mesmo efeito de novo renova o tempo
//   - tempos só correm com a bola em jogo
// ==================================================

const SPAWN_DELAY = { min: 12, max: 18 }; // segundos
const PICKUP_DISTANCE = 0.3; // somado ao raio da bola
const ROD_CLEARANCE = 0.8; // distância mínima entre o item e uma haste
const SPAWN_MARGIN = 0.8; // distância mínima das paredes

const randomBetween = (min, max) => min + Math.random() * (max - min);

// Ponto aleatório no gramado, longe das hastes (os bonecos tapariam o item)
function randomSpawnPoint() {
    const halfLength = TABLE.fieldLength / 2 - SPAWN_MARGIN;
    const halfWidth = TABLE.fieldWidth / 2 - SPAWN_MARGIN;
    for (let attempt = 0; attempt < 50; attempt++) {
        const x = randomBetween(-halfLength, halfLength);
        if (ROD_LINES.every((line) => Math.abs(line.x - x) > ROD_CLEARANCE)) {
            return { x, z: randomBetween(-halfWidth, halfWidth) };
        }
    }
    return { x: 0, z: 1.5 };
}

// Amarelos valem para os dois times: guardados sem time
function effectKey(type, team) {
    return POWER_UP_TYPES[type].category === "yellow" ? type : `${type}:${team}`;
}

export function createPowerUpSystem({ scene, onPickup }) {
    const types = Object.keys(POWER_UP_TYPES);
    const effects = new Map(); // key -> { type, team, timeLeft }
    let item = null;
    let spawnTimer = randomBetween(SPAWN_DELAY.min, SPAWN_DELAY.max);

    function removeItem() {
        if (!item) return;
        scene.remove(item);
        item.traverse((child) => {
            if (!child.isMesh) return;
            child.geometry.dispose();
            child.material.dispose();
        });
        item = null;
    }

    function spawn(type = types[Math.floor(Math.random() * types.length)]) {
        removeItem();
        const { x, z } = randomSpawnPoint();
        item = createPowerUp(type);
        item.position.set(x, 0, z);
        scene.add(item);
    }

    function activate(type, team) {
        const yellow = POWER_UP_TYPES[type].category === "yellow";
        effects.set(effectKey(type, team), {
            type,
            team: yellow ? null : team,
            timeLeft: POWER_UP_TYPES[type].duration,
        });
    }

    function tryPickup(ball, lastTeam) {
        if (!item || !lastTeam) return;
        const dx = ball.position.x - item.position.x;
        const dz = ball.position.z - item.position.z;
        if (Math.hypot(dx, dz) > ball.userData.radius + PICKUP_DISTANCE) return;

        const type = item.userData.type;
        removeItem();
        spawnTimer = randomBetween(SPAWN_DELAY.min, SPAWN_DELAY.max);
        activate(type, lastTeam);
        onPickup?.(type, lastTeam);
    }

    // playing = bola em jogo (relógio correndo)
    function update(dt, time, { playing, ball, lastTeam }) {
        if (item) updatePowerUp(item, time);
        if (!playing) return;

        for (const [key, effect] of effects) {
            effect.timeLeft -= dt;
            if (effect.timeLeft <= 0) effects.delete(key);
        }

        if (!item) {
            spawnTimer -= dt;
            if (spawnTimer <= 0) spawn();
        }
        tryPickup(ball, lastTeam);
    }

    function isActive(type, team = null) {
        return effects.has(team ? `${type}:${team}` : type);
    }

    // Fim de tempo, fim de partida ou nova partida: campo limpo
    function clear() {
        removeItem();
        effects.clear();
        spawnTimer = randomBetween(SPAWN_DELAY.min, SPAWN_DELAY.max);
    }

    return {
        types,
        update,
        activate,
        spawn,
        isActive,
        clear,
        activeEffects: () => [...effects.values()],
        get item() { return item; },
    };
}
