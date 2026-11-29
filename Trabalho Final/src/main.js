import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createTable, TABLE, goalWidths, setGoalWidth } from "./table.js";
import { createBalls, createBallStand, BALL_TYPES } from "./balls.js";
import {
    createRoom, createLights, toggleLight, updateEnvironmentReflection, LAMP_LAYER,
    startBlackout, updateBlackout, endBlackout, isBlackout,
} from "./environment.js";
import { loadWoodTextures, createUvCheckerTexture } from "./textures.js";
import { updateBall, touchState } from "./physics.js";
import { POWER_UP_TYPES } from "./powerup.js";
import { createPowerUpSystem } from "./powerups.js";
import { setRetroMode } from "./player.js";
import * as scoreboard from "./scoreboard.js";
import {
    createStaminaBars, setStaminaSides, setStaminaDisabled, regenerateStamina, trySpendStamina, resetStamina,
    setInfiniteStamina, setTeamEffectChips,
} from "./stamina.js";

// ==================================================
// RENDERER + SCENE
// ==================================================

const renderer = new THREE.WebGLRenderer({ antialias: true });
const DEFAULT_PIXEL_RATIO = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(DEFAULT_PIXEL_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color("#1d1a22");
scene.fog = new THREE.Fog("#1d1a22", 30, 70);

// Mapa de ambiente usado só nos materiais metálicos (reflexo das hastes)
const pmrem = new THREE.PMREMGenerator(renderer);
const envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// ==================================================
// OBJECTS
// ==================================================

const { table, rodLines } = createTable(envMap);
scene.add(table);
scene.add(createRoom());
const lights = createLights(scene);

const standWood = new THREE.MeshStandardMaterial({ ...loadWoodTextures("light"), roughness: 1 });
const standMetal = new THREE.MeshStandardMaterial({ color: "#c9ced6", metalness: 0.95, roughness: 0.22, envMap });
const ballStand = createBallStand(standWood, standMetal);
scene.add(ballStand);

const balls = createBalls(envMap);
Object.values(balls).forEach((ball) => scene.add(ball));

const ballOrder = Object.keys(BALL_TYPES);
let activeBallIndex = 0;

// Bola ativa no centro do campo; as outras ficam no expositor
function placeBalls() {
    let slot = 0;
    ballOrder.forEach((type, index) => {
        const ball = balls[type];
        if (index === activeBallIndex) {
            ball.position.set(0, ball.userData.radius, 0);
        } else {
            const slotPosition = ballStand.userData.slots[slot++].clone();
            ball.position.copy(ballStand.localToWorld(slotPosition));
            ball.position.y += ball.userData.radius - 0.05;
        }
    });
}

// Power-ups sorteados no campo (lógica em powerups.js; efeitos aplicados
// em syncPowerUpEffects, mais abaixo)
const powerUps = createPowerUpSystem({
    scene,
    onPickup: showPowerUpBanner,
});

// Eixos e grade para conferir posições/escalas (tecla G)
const helpers = new THREE.Group();
helpers.add(new THREE.AxesHelper(4));
const grid = new THREE.GridHelper(TABLE.fieldLength, TABLE.fieldLength, "#ffffff", "#ffffff");
grid.position.y = 0.02;
grid.material.opacity = 0.25;
grid.material.transparent = true;
helpers.add(grid);
helpers.visible = false;
scene.add(helpers);

// ==================================================
// UV CHECKER (tecla U)
// Troca o "map" de todo material texturizado por uma grade numerada,
// mantendo repeat/offset/wrap de cada textura original. Mostra como as
// coordenadas UV de cada malha cobrem a superfície.
// ==================================================

const uvCheckerTexture = createUvCheckerTexture();
const originalMaps = new Map(); // material -> textura original

function toggleUvChecker() {
    if (originalMaps.size > 0) {
        originalMaps.forEach((map, material) => {
            material.map.dispose();
            material.map = map;
            material.needsUpdate = true;
        });
        originalMaps.clear();
        return;
    }

    scene.traverse((object) => {
        if (!object.isMesh) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
            if (!material.map || originalMaps.has(material)) continue;

            const checker = uvCheckerTexture.clone();
            checker.wrapS = material.map.wrapS;
            checker.wrapT = material.map.wrapT;
            checker.repeat.copy(material.map.repeat);
            checker.offset.copy(material.map.offset);
            checker.needsUpdate = true;

            originalMaps.set(material, material.map);
            material.map = checker;
            material.needsUpdate = true;
        }
    });
}

// ==================================================
// CAMERA (uma única PerspectiveCamera que transita entre poses)
//   firstHalf  -> lateral elevada, lado das manoplas vermelhas (+Z)
//   secondHalf -> mesma câmera espelhada, lado das manoplas azuis (-Z)
//   topDown    -> power-up "2D": vista de cima, o jogo parece um Pong
// ==================================================

const CAMERA_POSES = {
    firstHalf: {
        label: "1st half",
        position: new THREE.Vector3(0, 13.4, 8.4),
        target: new THREE.Vector3(0, -0.5, 0.4),
        fov: 50,
    },
    secondHalf: {
        label: "2nd half (mirrored)",
        position: new THREE.Vector3(0, 13.4, -8.4),
        target: new THREE.Vector3(0, -0.5, -0.4),
        fov: 50,
    },
    topDown: {
        label: "2D power-up (top view)",
        position: new THREE.Vector3(0, 17, 0.01),
        target: new THREE.Vector3(0, 0, 0),
        fov: 45,
    },
};

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 200);
camera.layers.enable(LAMP_LAYER);
const cameraTarget = new THREE.Vector3();
let cameraPose = null;

function setCameraPose(name, instant = false) {
    cameraPose = CAMERA_POSES[name];
    const pose = cameraPose;

    // A vista de cima segue o lado do tempo atual
    if (name === "topDown") pose.position.z = match.half === 1 ? 0.01 : -0.01;

    // Luminárias escondidas na vista de cima para não tapar o campo
    if (name === "topDown") camera.layers.disable(LAMP_LAYER);
    else camera.layers.enable(LAMP_LAYER);

    if (instant) {
        camera.position.copy(pose.position);
        cameraTarget.copy(pose.target);
        camera.fov = pose.fov;
        camera.updateProjectionMatrix();
    }
}

// ==================================================
// SIDE SWITCH (troca de tempo)
// A câmera gira 180° no sentido horário (visto de cima) em torno do centro
// do campo, sempre olhando para ele. Em coordenadas polares no plano XZ,
// ângulo = atan2(x, z); sentido horário visto de cima = ângulo diminuindo.
// ==================================================

const SIDE_SWITCH_DURATION = 3; // segundos
let sideSwitch = null;

function polarOf(vector) {
    return { angle: Math.atan2(vector.x, vector.z), radius: Math.hypot(vector.x, vector.z) };
}

function startSideSwitch(onFinish) {
    const camStart = polarOf(camera.position);
    const camEnd = polarOf(cameraPose.position);
    const targetStart = polarOf(cameraTarget);
    const targetEnd = polarOf(cameraPose.target);

    sideSwitch = {
        time: 0,
        startAngle: camStart.angle,
        sweep: THREE.MathUtils.euclideanModulo(camStart.angle - camEnd.angle, Math.PI * 2),
        radius: [camStart.radius, camEnd.radius],
        height: [camera.position.y, cameraPose.position.y],
        targetRadius: [targetStart.radius, targetEnd.radius],
        targetHeight: [cameraTarget.y, cameraPose.target.y],
        fov: [camera.fov, cameraPose.fov],
        onFinish,
    };
}

function updateSideSwitch(dt) {
    const s = sideSwitch;
    s.time += dt;
    const t = Math.min(s.time / SIDE_SWITCH_DURATION, 1);
    const eased = t * t * (3 - 2 * t); // smoothstep: começa e termina devagar
    const lerp = ([a, b]) => a + (b - a) * eased;

    const angle = s.startAngle - s.sweep * eased;
    const radius = lerp(s.radius);
    const targetRadius = lerp(s.targetRadius);

    camera.position.set(Math.sin(angle) * radius, lerp(s.height), Math.cos(angle) * radius);
    cameraTarget.set(Math.sin(angle) * targetRadius, lerp(s.targetHeight), Math.cos(angle) * targetRadius);
    camera.fov = lerp(s.fov);
    camera.updateProjectionMatrix();
    camera.lookAt(cameraTarget);

    if (t >= 1) {
        sideSwitch = null;
        s.onFinish();
    }
}

// Interpolação suave da câmera até a pose atual
function updateCamera(dt) {
    if (sideSwitch) {
        updateSideSwitch(dt);
        return;
    }

    const t = 1 - Math.exp(-4 * dt);
    camera.position.lerp(cameraPose.position, t);
    cameraTarget.lerp(cameraPose.target, t);
    camera.fov += (cameraPose.fov - camera.fov) * t;
    camera.updateProjectionMatrix();
    camera.lookAt(cameraTarget);
}

// ==================================================
// MATCH STATE
// ==================================================

const HALF_DURATION = 120; // segundos por tempo
const GOALS_TO_WIN = 6;
const GOAL_CELEBRATION_TIME = 1; // bola parada dentro do gol, luz piscando
const GOAL_RESTART_TIME = 1; // bola parada no meio de campo antes de rolar
const GOAL_FLASH_INTERVAL = 0.15; // pisca-pisca da luz do gol
const FINAL_SECONDS = 10; // efeito de "últimos segundos" no relógio
const HALFTIME_TITLE_TIME = 2; // "Fim do primeiro tempo" antes do giro
const COUNTDOWN_FROM = 3;

// Textos exibidos na tela (conteúdo para o jogador, em português)
const TEAM_NAMES = { red: "Time 1", blue: "Time 2" };
const TEXT = {
    halftime: "Fim do primeiro tempo",
    go: "Valendo!",
    matchOver: "Fim da Partida",
    victory: (team) => `Vitória do ${TEAM_NAMES[team]}`,
    draw: "Empate",
    newMatchHint: "Pressione R para uma nova partida",
};

// phase controla o que roda em cada frame:
//   playing   -> relógio, hastes e bola em movimento
//   goal      -> relógio parado: 1 s com a bola no gol + 1 s no meio de campo
//   halftime  -> intervalo: mensagem e giro da câmera
//   switching -> câmera voltando ao lado do 1º tempo numa nova partida
//   countdown -> contagem 3, 2, 1 e "Valendo!" (início de cada tempo)
//   ended     -> fim da partida, esperando R
const match = {
    half: 1,
    clock: HALF_DURATION,
    score: { red: 0, blue: 0 },
    phase: "playing",
    phaseTime: 0,
    halftimeStage: null, // "title" | "rotating"
    countdownShown: null,
};

const ballVelocity = new THREE.Vector3();

const scoreCounters = {
    red: table.getObjectByName("Red score counter"),
    blue: table.getObjectByName("Blue score counter"),
};

// Contas do ábaco: as marcadas deslizam para a ponta direita do fio
function updateScoreCounters() {
    for (const team of ["red", "blue"]) {
        const beads = scoreCounters[team].userData.beads;
        beads.forEach((bead, i) => {
            const scoredSlot = beads.length - 1 - i;
            bead.position.x = scoredSlot < match.score[team]
                ? 1.0 - scoredSlot * 0.24
                : -1.0 + i * 0.24;
        });
    }
    scoreboard.setScore(match.score);
}

function activeBall() {
    return balls[ballOrder[activeBallIndex]];
}

function setPhase(phase) {
    match.phase = phase;
    match.phaseTime = 0;
    match.newBallPlaced = false;
}

// Bola parada no centro (intervalo, fim de partida, troca de lado)
// Toda bola que entra em campo (início de tempo e reposição após gol) tem o
// tipo sorteado com peso: 40% normal, 30% pesada, 30% leve
const BALL_WEIGHTS = { normal: 0.4, heavy: 0.3, light: 0.3 };

function drawRandomBall() {
    let roll = Math.random();
    let chosen = ballOrder[ballOrder.length - 1];
    for (const type of ballOrder) {
        roll -= BALL_WEIGHTS[type];
        if (roll < 0) {
            chosen = type;
            break;
        }
    }
    activeBallIndex = ballOrder.indexOf(chosen);
    placeBalls(); // a anterior volta para o expositor
    updateHud();
}

function resetBallToCenter() {
    const ball = activeBall();
    ball.position.set(0, ball.userData.radius, 0);
    ballVelocity.set(0, 0, 0);
    touchState.lastTeam = null;
}

// Saída de bola: centro do campo, lado sorteado (+X ou -X) e leve ângulo
function kickOff() {
    const ball = activeBall();
    ball.position.set(0, ball.userData.radius, 0);
    touchState.lastTeam = null; // bola sem dono até alguém encostar

    const side = Math.random() < 0.5 ? -1 : 1;
    const angle = (Math.random() - 0.5) * 0.6;
    const speed = 3 / Math.sqrt(ball.userData.mass); // bola leve sai mais rápido
    ballVelocity.set(side * Math.cos(angle) * speed, 0, Math.sin(angle) * speed);
}

function halfPose(half) {
    return half === 1 ? "firstHalf" : "secondHalf";
}

function startHalf(half) {
    match.half = half;
    match.clock = HALF_DURATION;
    clearPowerUps();
    setCameraPose(halfPose(half));
    setStaminaSides(half);
    updateHud();
}

// --------------------------------------------------
// POWER-UP EFFECTS
// O sistema (powerups.js) só sabe quais efeitos estão ativos. Aqui cada
// efeito liga/desliga na cena quando o estado muda (borda de subida/descida).
// --------------------------------------------------

const RETRO_PIXEL_RATIO = 0.4; // 2D: imagem em ~2/5 da resolução, ampliada sem suavizar
const appliedEffects = {
    blackout: false,
    view2d: false,
    infiniteStamina: { red: false, blue: false },
};
const SHRUNK_GOAL_SCALE = 0.6; // gol menor (verde): 60% da largura
const GROWN_GOAL_SCALE = 1.5; // gol maior (vermelho): 150% da largura
const SMALL_PLAYER_SCALE = { width: 0.55, height: 0.88 }; // Bonecos menores (vermelho): mais finos e um pouco mais baixos.
const PLAYER_RESIZE_RATE = 8;
const GOAL_RESIZE_RATE = 6;

function updatePlayerScales(dt) {
    const t = 1 - Math.exp(-PLAYER_RESIZE_RATE * dt);
    for (const line of rodLines) {
        const scale = line.userData.playerScale;
        const small = powerUps.isActive("shrinkPlayers", line.userData.team);
        const target = small ? SMALL_PLAYER_SCALE : { width: 1, height: 1 };
        if (scale.width === target.width && scale.height === target.height) continue;

        scale.width += (target.width - scale.width) * t;
        scale.height += (target.height - scale.height) * t;
        if (Math.abs(target.width - scale.width) < 1e-3) scale.width = target.width;
        if (Math.abs(target.height - scale.height) < 1e-3) scale.height = target.height;
        line.userData.players.forEach((player) => player.scale.set(scale.width, scale.height, scale.width));
    }
}

function showPowerUpBanner(type, team) {
    const { title, category } = POWER_UP_TYPES[type];
    const subtitle = category === "yellow" ? "" : TEAM_NAMES[team];
    scoreboard.showBanner(title, { subtitle, pop: true, duration: 1.2 });
}

function updateGoalWidths(dt) {
    const t = 1 - Math.exp(-GOAL_RESIZE_RATE * dt);
    for (const team of ["red", "blue"]) {
        let target = TABLE.goalWidth;
        if (powerUps.isActive("shrinkOwnGoal", team)) target *= SHRUNK_GOAL_SCALE;
        if (powerUps.isActive("growOwnGoal", team)) target *= GROWN_GOAL_SCALE;
        const current = goalWidths[team];
        if (Math.abs(target - current) < 1e-3) {
            if (current !== target) setGoalWidth(team, target);
            continue;
        }
        setGoalWidth(team, current + (target - current) * t);
    }
}

// Power-up 2D: câmera de cima, imagem pixelada, bonecos viram blocos
// chapados (cara de Pong) e roletão desligado
function setRetroView(on) {
    setCameraPose(on ? "topDown" : halfPose(match.half));
    renderer.setPixelRatio(on ? RETRO_PIXEL_RATIO : DEFAULT_PIXEL_RATIO);
    renderer.domElement.classList.toggle("retro", on);
    rodLines.forEach((line) => line.userData.players.forEach((player) => setRetroMode(player, on)));
    setStaminaDisabled(on);
}

function syncPowerUpEffects() {
    const blackoutOn = powerUps.isActive("blackout");
    if (blackoutOn !== appliedEffects.blackout) {
        appliedEffects.blackout = blackoutOn;
        if (blackoutOn) startBlackout(scene, lights);
        else endBlackout(scene, lights);
        updateHud();
    }

    const view2dOn = powerUps.isActive("view2d");
    if (view2dOn !== appliedEffects.view2d) {
        appliedEffects.view2d = view2dOn;
        setRetroView(view2dOn);
        updateHud();
    }

    for (const team of ["red", "blue"]) {
        const infiniteOn = powerUps.isActive("infiniteStamina", team);
        if (infiniteOn !== appliedEffects.infiniteStamina[team]) {
            appliedEffects.infiniteStamina[team] = infiniteOn;
            setInfiniteStamina(team, infiniteOn);
            updateHud();
        }
    }
}

// Fim de tempo, fim de partida e nova partida: sem item nem efeito
function clearPowerUps() {
    powerUps.clear();
    syncPowerUpEffects();
}

// Depuração (tecla P): aplica cada power-up em sequência
let debugPowerUpIndex = 0;

function debugNextPowerUp() {
    const type = powerUps.types[debugPowerUpIndex];
    debugPowerUpIndex = (debugPowerUpIndex + 1) % powerUps.types.length;
    powerUps.activate(type, "red");
    showPowerUpBanner(type, "red");
    syncPowerUpEffects();
}

// --------------------------------------------------
// GOAL FLASH: a PointLight do gol onde a bola entrou acende e apaga
// --------------------------------------------------

let goalFlash = null;

function startGoalFlash(light) {
    stopGoalFlash();
    goalFlash = { light, time: 0, baseIntensity: light.userData.baseIntensity, wasVisible: light.visible };
    light.visible = true;
}

function updateGoalFlash(dt) {
    if (!goalFlash) return;
    goalFlash.time += dt;
    const on = Math.floor(goalFlash.time / GOAL_FLASH_INTERVAL) % 2 === 0;
    goalFlash.light.intensity = on ? goalFlash.baseIntensity * 4 : 0;
    if (goalFlash.time >= GOAL_CELEBRATION_TIME) stopGoalFlash();
}

function stopGoalFlash() {
    if (!goalFlash) return;
    // No apagão a luz do gol volta para apagada
    goalFlash.light.intensity = isBlackout() ? 0 : goalFlash.baseIntensity;
    goalFlash.light.visible = goalFlash.wasVisible;
    goalFlash = null;
}

function onGoal(scorer) {
    match.score[scorer] += 1;
    updateScoreCounters();

    // Gol do azul = bola entrou no gol vermelho (-X), e vice-versa
    const [redGoalLight, blueGoalLight] = lights.goalLights;
    startGoalFlash(scorer === "blue" ? redGoalLight : blueGoalLight);

    if (match.score[scorer] >= GOALS_TO_WIN) endMatch();
    else setPhase("goal");
    updateHud();
}

// Pausa do gol (relógio parado): 1 s com a bola dentro do gol enquanto a
// luz pisca, depois 1 s parada no meio de campo, e então volta a rolar
function updateGoalPause() {
    if (match.phaseTime < GOAL_CELEBRATION_TIME) return;
    if (match.phaseTime < GOAL_CELEBRATION_TIME + GOAL_RESTART_TIME) {
        // Primeiro frame da reposição: sorteia a bola que volta ao campo
        if (!match.newBallPlaced) {
            match.newBallPlaced = true;
            drawRandomBall();
        }
        resetBallToCenter();
        return;
    }
    kickOff();
    setPhase("playing");
}

// --------------------------------------------------
// COUNTDOWN: 3, 2, 1 -> "Valendo!" -> saída de bola
// --------------------------------------------------

function startCountdown() {
    drawRandomBall();
    resetBallToCenter();
    setPhase("countdown");
    match.countdownShown = null;
}

function updateCountdown() {
    const remaining = COUNTDOWN_FROM - Math.floor(match.phaseTime);
    if (remaining > 0) {
        if (match.countdownShown !== remaining) {
            match.countdownShown = remaining;
            scoreboard.showBanner(String(remaining), { pop: true });
        }
        return;
    }

    scoreboard.showBanner(TEXT.go, { pop: true, duration: 1 });
    kickOff();
    setPhase("playing");
}

// --------------------------------------------------
// HALFTIME: mensagem -> giro da câmera -> 3, 2, 1 -> "Valendo!"
// --------------------------------------------------

function startHalftime() {
    clearPowerUps();
    resetBallToCenter();
    setPhase("halftime");
    match.halftimeStage = "title";
    scoreboard.showBanner(TEXT.halftime);
}

function updateHalftime() {
    if (match.halftimeStage === "title" && match.phaseTime >= HALFTIME_TITLE_TIME) {
        match.halftimeStage = "rotating";
        scoreboard.hideBanner();
        startHalf(2);
        startSideSwitch(() => {
            match.halftimeStage = null;
            startCountdown();
        });
    }
}

// --------------------------------------------------
// END OF MATCH (6 gols ou fim do 2º tempo) e nova partida (R)
// --------------------------------------------------

function endMatch() {
    clearPowerUps();
    setPhase("ended");
    ballVelocity.set(0, 0, 0);

    const { red, blue } = match.score;
    const result = red === blue ? TEXT.draw : TEXT.victory(red > blue ? "red" : "blue");
    scoreboard.showBanner(TEXT.matchOver, { subtitle: result, hint: TEXT.newMatchHint });
}

function newMatch() {
    stopGoalFlash();
    scoreboard.hideBanner();
    match.score.red = 0;
    match.score.blue = 0;
    updateScoreCounters();
    resetStamina();

    const cameraOnSecondHalfSide = match.half === 2;
    startHalf(1);
    resetBallToCenter();

    // Se a câmera está do lado do 2º tempo, gira de volta antes da contagem
    if (cameraOnSecondHalfSide) {
        setPhase("switching");
        startSideSwitch(startCountdown);
    } else {
        sideSwitch = null;
        startCountdown();
    }
}

// Relógio só corre com a bola em jogo; ao zerar, intervalo ou fim de jogo
function updateMatchClock(dt) {
    match.clock -= dt;
    if (match.clock > 0) return;
    match.clock = 0;
    if (match.half === 1) startHalftime();
    else endMatch();
}

function updateMatch(dt) {
    match.phaseTime += dt;
    if (match.phase === "playing") updateMatchClock(dt);
    else if (match.phase === "goal") updateGoalPause();
    else if (match.phase === "halftime") updateHalftime();
    else if (match.phase === "countdown") updateCountdown();

    const isFinalSeconds = (match.phase === "playing" || match.phase === "goal")
        && match.clock > 0 && match.clock <= FINAL_SECONDS;
    scoreboard.setClock(match.clock, isFinalSeconds);
}

// ==================================================
// INPUT
// As duas hastes de cada time se movem juntas.
//   Vermelho: W/S desliza, C chuta, V roletão
//   Azul:     ↑/↓ desliza, J chuta, K roletão
// "Para cima" é relativo à tela: no 2º tempo a câmera inverte o eixo Z.
// ==================================================

const pressedKeys = new Set();
const teamLines = {
    red: rodLines.filter((line) => line.userData.team === "red"),
    blue: rodLines.filter((line) => line.userData.team === "blue"),
};

const CONTROLS = {
    red: { up: "w", down: "s", kick: "c", spin: "v" },
    blue: { up: "arrowup", down: "arrowdown", kick: "j", spin: "k" },
};

// Roletão: a haste dá voltas completas para frente, rápido no começo e
// desacelerando até parar na posição de repouso (múltiplo de 2π)
const SPIN = {
    turns: 3,
    duration: 0.9, // segundos
};

// Hastes respondem com a bola em jogo e na pausa curta do gol
function rodsActive() {
    return match.phase === "playing" || match.phase === "goal";
}

function kick(team) {
    teamLines[team].forEach((line) => {
        const data = line.userData;
        if (data.kickTime < 0 && data.spinTime < 0) data.kickTime = 0;
    });
}

// Gasta uma divisão da barra; não acumula roletão sobre roletão.
// Desligado no power-up 2D (o "Pong" não tem roletão).
function spin(team) {
    if (powerUps.isActive("view2d")) return;
    const lines = teamLines[team];
    if (lines.some((line) => line.userData.spinTime >= 0)) return;
    if (!trySpendStamina(team)) return;
    lines.forEach((line) => {
        line.userData.kickTime = -1;
        line.userData.spinTime = 0;
    });
}

window.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    pressedKeys.add(key);

    if (key.startsWith("arrow")) event.preventDefault();
    if (rodsActive()) {
        if (key === CONTROLS.red.kick) kick("red");
        if (key === CONTROLS.blue.kick) kick("blue");
        if (key === CONTROLS.red.spin && !event.repeat) spin("red");
        if (key === CONTROLS.blue.spin && !event.repeat) spin("blue");
    }

    // Teclas 1–6: liga/desliga cada fonte de luz
    const lightIndex = Number(key) - 1;
    if (lightIndex >= 0 && lightIndex < lights.switchable.length) {
        toggleLight(lights.switchable[lightIndex]);
        updateEnvironmentReflection(scene, lights.switchable);
        updateHud();
    }

    // Teclas de depuração (U e G funcionam até durante o giro da câmera)
    if (key === "u") {
        toggleUvChecker();
        updateHud();
    }
    if (key === "g") helpers.visible = !helpers.visible;
    if (key === "escape") hudPanel.hidden = !hudPanel.hidden;
    if (key === "r") newMatch();
    if (match.phase !== "playing") return;
    if (key === "p") debugNextPowerUp();
    if (key === "o") powerUps.spawn(); // depuração: sorteia um item no campo agora
    // Depuração: pula para os últimos segundos do tempo atual
    if (key === "t") match.clock = Math.min(match.clock, FINAL_SECONDS + 2);
    if (key === "b") {
        activeBallIndex = (activeBallIndex + 1) % ballOrder.length;
        placeBalls();
        kickOff();
        updateHud();
    }
});
window.addEventListener("keyup", (event) => pressedKeys.delete(event.key.toLowerCase()));

function updateRods(dt) {
    const slideSpeed = 4;
    const screenUp = match.half === 1 ? -1 : 1; // sentido de Z que aparece "para cima"

    for (const team of ["red", "blue"]) {
        const controls = CONTROLS[team];
        let input = 0;
        if (pressedKeys.has(controls.up)) input += screenUp;
        if (pressedKeys.has(controls.down)) input -= screenUp;

        teamLines[team].forEach((line) => {
            const data = line.userData;
            const previousZ = line.position.z;
            line.position.z = THREE.MathUtils.clamp(previousZ + input * slideSpeed * dt, data.minZ, data.maxZ);
            data.slideVelocity = (line.position.z - previousZ) / dt;
        });
    }
}

// ==================================================
// HUD
// ==================================================

const hudPanel = document.getElementById("hud");
const hud = document.getElementById("hud-status");

const effectChips = document.getElementById("effects");

function effectChip(effect) {
    const type = POWER_UP_TYPES[effect.type];
    return `<span class="effect-chip ${type.category}">${type.title.replace("!", "")} ${Math.ceil(effect.timeLeft)}s</span>`;
}

function renderEffectChips() {
    const effects = powerUps.activeEffects();
    effectChips.innerHTML = effects.filter((effect) => !effect.team).map(effectChip).join("");
    for (const team of ["red", "blue"]) {
        setTeamEffectChips(team, effects.filter((effect) => effect.team === team).map(effectChip).join(""));
    }
}

function updateHud() {
    const ball = BALL_TYPES[ballOrder[activeBallIndex]];
    const powerUp = powerUps.activeEffects()
        .map((effect) => `<div class="power-up">${POWER_UP_TYPES[effect.type].label}: ${Math.ceil(effect.timeLeft)}s</div>`)
        .join("");
    renderEffectChips();
    hud.innerHTML = `
        <div>Half: <b>${match.half}</b> · Phase: <b>${match.phase}</b></div>
        <div>Camera: <b>${sideSwitch ? "Switching sides…" : cameraPose.label}</b></div>
        <div>Ball on field: <b>${ball.label}</b></div>
        ${powerUp}
        <div class="lights">
            ${lights.switchable.map((entry, i) => `
                <span class="${entry.light.visible ? "on" : "off"}">${i + 1} ${entry.label}</span>
            `).join("")}
        </div>
        ${originalMaps.size > 0 ? `<div class="power-up">UV checker on</div>` : ""}
    `;
}

// ==================================================
// ANIMATION
// ==================================================

// Curva do chute: recua, gira para frente rápido e volta ao repouso
function kickAngle(t) {
    if (t < 0.1) return -0.7 * (t / 0.1);
    if (t < 0.22) return -0.7 + 2.1 * ((t - 0.1) / 0.12);
    if (t < 0.5) return 1.4 * (1 - (t - 0.22) / 0.28);
    return 0;
}

const clock = new THREE.Clock();
let hudTimer = 0;

function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const time = clock.elapsedTime;

    // Relógio, gols, intervalo e fim de partida
    updateMatch(dt);
    updateGoalFlash(dt);

    // Power-up 2D com duração limitada (só conta com a bola em jogo)

    if (rodsActive()) {
        updateRods(dt);
        regenerateStamina(dt);
    }

    rodLines.forEach((line) => {
        const data = line.userData;
        const direction = data.team === "red" ? 1 : -1;
        const previousRotation = line.rotation.z;
        data.previousRotation = previousRotation;

        if (data.spinTime >= 0) {
            data.spinTime += dt;
            const t = Math.min(data.spinTime / SPIN.duration, 1);
            const eased = 1 - (1 - t) * (1 - t); // ease-out: começa veloz e freia
            line.rotation.z = direction * SPIN.turns * Math.PI * 2 * eased;
        } else if (data.kickTime >= 0) {
            data.kickTime += dt;
            line.rotation.z = direction * kickAngle(data.kickTime);
            if (data.kickTime > 0.5) data.kickTime = -1;
        }
        data.angularVelocity = (line.rotation.z - previousRotation) / dt;

        // Fim do roletão: volta o ângulo para 0 (mesma pose visual) e desloca
        // a rotação anterior junto, para a física não ver um giro para trás
        if (data.spinTime >= SPIN.duration) {
            data.spinTime = -1;
            data.previousRotation -= line.rotation.z;
            line.rotation.z = 0;
        }

        // Pequena animação ociosa: braços balançando e cabeça olhando ao redor
        data.players.forEach((player, i) => {
            const { parts } = player.userData;
            const phase = time * 2 + i + line.position.x;
            parts.leftArm.shoulder.rotation.x = Math.sin(phase) * 0.12;
            parts.rightArm.shoulder.rotation.x = -Math.sin(phase) * 0.12;
            parts.head.rotation.y = Math.sin(phase * 0.5) * 0.25;
        });
    });

    // Bola depois das hastes, para usar as velocidades deste frame
    if (match.phase === "playing") updateBall(activeBall(), ballVelocity, rodLines, dt, onGoal);

    // Power-ups: sorteio, coleta pela bola (já na posição deste frame) e
    // tempo dos efeitos; depois liga/desliga o que mudou
    powerUps.update(dt, time, {
        playing: match.phase === "playing",
        ball: activeBall(),
        lastTeam: touchState.lastTeam,
    });
    syncPowerUpEffects();
    updateGoalWidths(dt);
    updatePlayerScales(dt);
    updateBlackout(scene, lights, dt);

    updateCamera(dt);

    // HUD do relógio atualizado 4x por segundo
    hudTimer += dt;
    if (hudTimer > 0.25) {
        hudTimer = 0;
        updateHud();
    }

    renderer.render(scene, camera);
}

// ==================================================
// START
// ==================================================

placeBalls();
createStaminaBars({ label: "Roletão", keys: { red: "V", blue: "K" } });
setCameraPose("firstHalf", true);
scoreboard.setTeamNames(TEAM_NAMES);
updateScoreCounters();
startHalf(1);
startCountdown(); // 3, 2, 1 e saída de bola com lado sorteado
animate();

// ==================================================
// RESIZE
// ==================================================

window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// Exposto para inspeção no console do navegador
window.totobolim = { scene, camera, renderer, rodLines, balls, lights, match, ballVelocity, cameraTarget, powerUps, touchState };
