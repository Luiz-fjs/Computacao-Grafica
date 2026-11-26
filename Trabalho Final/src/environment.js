import * as THREE from "three";
import { TABLE } from "./table.js";
import { loadImageTextureSet, PBR_MAPS } from "./textures.js";

export const LAMP_LAYER = 1;

// ==================================================
// ROOM (piso de parquet)
// Textura fotográfica do ambientCG (CC0). O repeat é calculado pelo
// tamanho de cada repetição em unidades do mundo, para os texels ficarem
// quadrados.
// ==================================================

const FLOOR_TEXTURE = "assets/textures/woodfloor070/WoodFloor070_1K-JPG";
const FLOOR_SIZE = 80;
const FLOOR_TILE_SIZE = 6;

export function createRoom() {
    const room = new THREE.Group();
    room.name = "Room";

    const floorRepeat = FLOOR_SIZE / FLOOR_TILE_SIZE;
    const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE),
        new THREE.MeshStandardMaterial({
            ...loadImageTextureSet(FLOOR_TEXTURE, PBR_MAPS, floorRepeat, floorRepeat),
            roughness: 1,
        })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = TABLE.floorY;
    floor.receiveShadow = true;
    room.add(floor);

    return room;
}

// ==================================================
// HANGING LAMP (fio + cúpula + lâmpada + SpotLight)
// ==================================================

function createHangingLamp(x, z) {
    const lamp = new THREE.Group();
    lamp.name = "Hanging lamp";
    lamp.position.set(x, 6.5, z);

    const cord = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 8, 8),
        new THREE.MeshStandardMaterial({ color: "#222222" })
    );
    cord.position.y = 4.4;
    lamp.add(cord);

    // Cúpula: cilindro aberto em forma de tronco de cone
    const shade = new THREE.Mesh(
        new THREE.CylinderGeometry(0.35, 1.3, 0.8, 40, 1, true),
        new THREE.MeshStandardMaterial({ color: "#1f5e3a", metalness: 0.4, roughness: 0.4, side: THREE.DoubleSide })
    );
    shade.position.y = 0.4;
    shade.castShadow = true;
    lamp.add(shade);

    const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 20, 16),
        new THREE.MeshStandardMaterial({ color: "#fff3c4", emissive: "#ffe9a8", emissiveIntensity: 2 })
    );
    bulb.position.y = 0.15;
    lamp.add(bulb);

    const spot = new THREE.SpotLight("#ffe6b0", 90, 20, 0.62, 0.55, 2);
    spot.position.set(0, 0.1, 0);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.bias = -0.0004;
    lamp.add(spot);

    // Alvo da SpotLight: direto para baixo, sobre o campo
    spot.target.position.set(0, -6.5, 0);
    lamp.add(spot.target);

    // Malhas da luminária na camada 1: a câmera superior não enxerga essa
    // camada, assim as cúpulas não tapam a visão de cima do campo
    [cord, shade, bulb].forEach((mesh) => mesh.layers.set(LAMP_LAYER));

    return { lamp, spot, bulb };
}

// ==================================================
// LIGHTS (várias fontes de luz)
// ==================================================

export function createLights(scene) {
    // 1) Luz ambiente hemisférica (céu/chão) para não ter sombras pretas
    const hemisphere = new THREE.HemisphereLight("#cfe3ff", "#5a3b22", 0.55);
    scene.add(hemisphere);

    // 2) Luz direcional "janela", principal geradora de sombras
    const sun = new THREE.DirectionalLight("#fff4e0", 1.3);
    sun.position.set(10, 16, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -14;
    sun.shadow.camera.right = 14;
    sun.shadow.camera.top = 14;
    sun.shadow.camera.bottom = -14;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 50;
    sun.shadow.bias = -0.0005;
    scene.add(sun);

    // 3 e 4) Duas luminárias pendentes com SpotLight sobre cada metade
    const lampLeft = createHangingLamp(-3.2, 0);
    const lampRight = createHangingLamp(3.2, 0);
    scene.add(lampLeft.lamp, lampRight.lamp);

    // 5 e 6) PointLights coloridas dentro de cada gol
    const goalOffset = TABLE.fieldLength / 2 + TABLE.wallThickness + 0.4;
    const redGoalLight = new THREE.PointLight("#ff4040", 4, 4, 2);
    redGoalLight.position.set(-goalOffset, 0.5, 0);
    const blueGoalLight = new THREE.PointLight("#4080ff", 4, 4, 2);
    blueGoalLight.position.set(goalOffset, 0.5, 0);
    scene.add(redGoalLight, blueGoalLight);

    // Lista na ordem das teclas 1 a 6, para ligar/desligar cada luz.
    // envWeight = quanto cada luz contribui para o reflexo do ambiente nos
    // metais (soma 1): com tudo apagado, o reflexo também some.
    const switchable = [
        { label: "Ambient (hemisphere)", light: hemisphere, envWeight: 0.3 },
        { label: "Window (directional)", light: sun, envWeight: 0.3 },
        { label: "Left lamp (spot)", light: lampLeft.spot, bulb: lampLeft.bulb, envWeight: 0.15 },
        { label: "Right lamp (spot)", light: lampRight.spot, bulb: lampRight.bulb, envWeight: 0.15 },
        { label: "Red goal (point)", light: redGoalLight, envWeight: 0.05 },
        { label: "Blue goal (point)", light: blueGoalLight, envWeight: 0.05 },
    ];

    // Intensidade "normal" de cada luz: apagão e pisca-pisca do gol mexem
    // em intensity e precisam saber para onde voltar
    switchable.forEach(({ light }) => { light.userData.baseIntensity = light.intensity; });

    return {
        hemisphere,
        sun,
        spots: [lampLeft.spot, lampRight.spot],
        goalLights: [redGoalLight, blueGoalLight],
        switchable,
    };
}

const BULB_EMISSIVE = 2;

// Liga/desliga uma luz; a lâmpada da luminária apaga junto com a SpotLight
export function toggleLight(entry) {
    entry.light.visible = !entry.light.visible;
    if (entry.bulb) entry.bulb.material.emissiveIntensity = entry.light.visible ? BULB_EMISSIVE : 0;
}

// ==================================================
// BLACKOUT (power-up amarelo "Apagão")
// Apaga tudo menos as luminárias, que piscam rápido como mau contato.
//
// O apagão mexe em intensity e nunca em visible: no three.js uma luz
// invisível sai da contagem de luzes da cena, e essa contagem faz parte da
// chave do shader. Trocar visible a cada piscada recompilaria os materiais
// várias vezes por segundo (engasgos). Com intensity = 0 a luz continua
// "existindo" para o shader e só para de contribuir.
// ==================================================

const FLICKER = {
    minInterval: 0.07, // segundos entre trocas de estado
    maxInterval: 0.22,
    levels: [0, 0.15, 0.6, 1, 1, 1], // sorteio: apagada, fraca, meia, acesa (acesa mais provável)
};

let blackout = null;

export function isBlackout() {
    return blackout !== null;
}

export function startBlackout(scene, lights) {
    blackout = {
        lamps: lights.switchable
            .filter((entry) => entry.bulb)
            .map((entry) => ({ entry, timer: 0 })),
    };
    lights.switchable
        .filter((entry) => !entry.bulb)
        .forEach(({ light }) => { light.intensity = 0; });
    updateBlackout(scene, lights, 0);
}

export function updateBlackout(scene, lights, dt) {
    if (!blackout) return;
    let changed = false;

    for (const lamp of blackout.lamps) {
        lamp.timer -= dt;
        if (lamp.timer > 0) continue;
        // Cada luminária com seu próprio ritmo: não piscam sincronizadas
        lamp.timer = FLICKER.minInterval + Math.random() * (FLICKER.maxInterval - FLICKER.minInterval);
        const level = FLICKER.levels[Math.floor(Math.random() * FLICKER.levels.length)];
        const { light, bulb } = lamp.entry;
        light.intensity = light.userData.baseIntensity * level;
        bulb.material.emissiveIntensity = light.visible ? BULB_EMISSIVE * level : 0;
        changed = true;
    }

    if (changed) updateEnvironmentReflection(scene, lights.switchable);
}

export function endBlackout(scene, lights) {
    if (!blackout) return;
    blackout = null;
    lights.switchable.forEach(({ light, bulb }) => {
        light.intensity = light.userData.baseIntensity;
        if (bulb) bulb.material.emissiveIntensity = light.visible ? BULB_EMISSIVE : 0;
    });
    updateEnvironmentReflection(scene, lights.switchable);
}

// ==================================================
// ENVIRONMENT REFLECTION
// Os metais (hastes, traves, expositor, bola pesada) usam um envMap gerado
// a partir do RoomEnvironment. Esse mapa é iluminação baseada em imagem:
// ele não passa pelas luzes da cena, então os metais continuariam brilhando
// com tudo apagado. Aqui a intensidade do reflexo acompanha as luzes acesas.
// ==================================================

// Materiais com envMap, coletados uma vez (o apagão chama isto várias
// vezes por segundo e não precisa percorrer a cena toda a cada piscada)
let envMaterials = null;

function collectEnvMaterials(scene) {
    const found = new Set();
    scene.traverse((object) => {
        if (object.isMesh && object.material.envMap) found.add(object.material);
    });
    return [...found];
}

export function updateEnvironmentReflection(scene, switchable) {
    // Cada luz contribui proporcionalmente a quanto está acesa agora
    const lightLevel = switchable.reduce((sum, { light, envWeight }) => {
        const strength = light.visible ? Math.min(light.intensity / light.userData.baseIntensity, 1) : 0;
        return sum + envWeight * strength;
    }, 0);

    envMaterials ??= collectEnvMaterials(scene);
    for (const material of envMaterials) {
        // Guarda a intensidade original na primeira vez
        material.userData.baseEnvMapIntensity ??= material.envMapIntensity;
        material.envMapIntensity = material.userData.baseEnvMapIntensity * lightLevel;
    }
}
