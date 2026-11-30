import * as THREE from "three";
import { TABLE, goalWidths } from "./table.js";

// ==================================================
// PARAMETERS
// ==================================================

export const BALL_PHYSICS = {
    minSpeed: 1.2, // a bola nunca para: evita travar em cantos
    maxSpeed: 14,
    kickSpeed: 10, // velocidade de um chute perfeito com a bola normal
    minKickAngularVelocity: 3, // rad/s para o contato contar como chute
    maxFootSpeed: 14, // velocidade do pé no auge do chute (normaliza a força)
    spinKickMultiplier: 1.7, // roletão: chute mais forte que o normal
    spinMaxSpeed: 22, // teto de velocidade logo após um roletão
    maxRotationStep: 0.3, // rad de giro da haste por subpasso (não "pular" a bola)
};

// Teto de velocidade atual: sobe no roletão e desce junto com a bola
// conforme ela perde velocidade, até voltar ao maxSpeed normal
let speedLimit = BALL_PHYSICS.maxSpeed;

const PLAYER_FOOTPRINT = {
    halfX: 0.11,
    halfZ: 0.17,
    legLength: 1.03, // distância do eixo da haste até a sola
};

// Último time que encostou na bola (dono do power-up coletado)
export const touchState = { lastTeam: null };

// ==================================================
// PLAYER CONTACT
// A haste gira em torno de Z. O ponto da perna que fica na altura do
// centro da bola está a "reach" do eixo, ao longo de (sen θ, -cos θ).
// Se o pé está levantado demais, a bola passa por baixo.
// ==================================================

function getFootContact(line, ballRadius) {
    const theta = line.rotation.z;
    const cos = Math.cos(theta);
    if (cos <= 0) return null;

    const drop = TABLE.rodHeight - ballRadius; // altura do eixo até o centro da bola
    const reach = drop / cos;
    if (reach > PLAYER_FOOTPRINT.legLength * line.userData.playerScale.height) return null;

    return {
        x: line.position.x + Math.sin(theta) * reach,
        // Velocidade tangencial horizontal do ponto de contato: ω × r
        footVelocityX: line.userData.angularVelocity * drop,
    };
}

const normal = new THREE.Vector3();
const playerVelocity = new THREE.Vector3();
const relativeVelocity = new THREE.Vector3();

function collideWithPlayers(ball, velocity, rodLines) {
    const { radius, mass, bounciness } = ball.userData;

    for (const line of rodLines) {
        const contact = getFootContact(line, radius);
        if (!contact) continue;

        const data = line.userData;
        const halfX = PLAYER_FOOTPRINT.halfX * data.playerScale.width;
        const halfZ = PLAYER_FOOTPRINT.halfZ * data.playerScale.width;
        const direction = data.team === "red" ? 1 : -1;

        for (const player of data.players) {
            const playerZ = line.position.z + player.position.z;
            const dx = ball.position.x - contact.x;
            const dz = ball.position.z - playerZ;

            // Círculo (bola) contra retângulo (pegada do boneco) no plano XZ
            const nx = dx - THREE.MathUtils.clamp(dx, -halfX, halfX);
            const nz = dz - THREE.MathUtils.clamp(dz, -halfZ, halfZ);
            const distance = Math.hypot(nx, nz);
            if (distance >= radius) continue;
            touchState.lastTeam = data.team;

            if (distance > 1e-6) {
                normal.set(nx / distance, 0, nz / distance);
                ball.position.x += normal.x * (radius - distance);
                ball.position.z += normal.z * (radius - distance);
            } else {
                // Centro da bola dentro do boneco: empurra para fora em X
                normal.set(Math.sign(dx) || direction, 0, 0);
                ball.position.x = contact.x + normal.x * (halfX + radius);
            }

            const isKick = data.angularVelocity * direction > BALL_PHYSICS.minKickAngularVelocity;

            if (isKick) {
                // Chute: quanto mais perto do eixo do boneco (dz ≈ 0), mais forte
                // e reto. Longe do eixo é um chute de raspão: fraco e desviado.
                const maxOffset = halfZ + radius;
                const centerFactor = 1 - Math.min(Math.abs(dz) / maxOffset, 1);
                const strength = 0.3 + 0.7 * centerFactor;
                const swing = Math.min(Math.abs(contact.footVelocityX) / BALL_PHYSICS.maxFootSpeed, 1);
                const isSpin = data.spinTime >= 0;
                const power = isSpin ? BALL_PHYSICS.spinKickMultiplier : 1;
                const speed = BALL_PHYSICS.kickSpeed * power * strength * (0.5 + 0.5 * swing) / Math.sqrt(mass);
                if (isSpin) speedLimit = BALL_PHYSICS.spinMaxSpeed;

                const deflection = Math.sign(dz) * (1 - centerFactor) * 0.9;
                velocity.set(direction, 0, deflection).normalize().multiplyScalar(speed);
                velocity.z += data.slideVelocity * 0.4; // puxar a haste dá efeito
            } else {
                // Rebote: reflete a velocidade relativa ao boneco em movimento
                playerVelocity.set(contact.footVelocityX, 0, data.slideVelocity);
                relativeVelocity.subVectors(velocity, playerVelocity);
                const approach = relativeVelocity.dot(normal);
                if (approach < 0) {
                    relativeVelocity.addScaledVector(normal, -(1 + bounciness) * approach);
                    velocity.addVectors(playerVelocity, relativeVelocity);
                }
            }
        }
    }
}

// ==================================================
// WALLS + GOALS
// ==================================================

function collideWithWalls(ball, velocity, onGoal) {
    const { radius, bounciness } = ball.userData;
    const halfLength = TABLE.fieldLength / 2;
    const halfWidth = TABLE.fieldWidth / 2;

    if (Math.abs(ball.position.z) > halfWidth - radius) {
        ball.position.z = Math.sign(ball.position.z) * (halfWidth - radius);
        velocity.z = -velocity.z * bounciness;
    }

    if (Math.abs(ball.position.x) > halfLength - radius) {
        const goalWidth = goalWidths[ball.position.x < 0 ? "red" : "blue"];
        const insideGoalMouth = Math.abs(ball.position.z) < goalWidth / 2 - radius;
        if (insideGoalMouth) {
            if (Math.abs(ball.position.x) > halfLength + radius) {
                onGoal(ball.position.x < 0 ? "blue" : "red");
                return true;
            }
        } else {
            ball.position.x = Math.sign(ball.position.x) * (halfLength - radius);
            velocity.x = -velocity.x * bounciness;
        }
    }
    return false;
}

// Garante velocidade mínima (nunca zero) e máxima
function clampSpeed(velocity) {
    const speed = velocity.length();
    speedLimit = Math.max(BALL_PHYSICS.maxSpeed, Math.min(speedLimit, speed));
    if (speed < 1e-4) {
        const angle = Math.random() * Math.PI * 2;
        velocity.set(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(BALL_PHYSICS.minSpeed);
    } else if (speed < BALL_PHYSICS.minSpeed) {
        velocity.multiplyScalar(BALL_PHYSICS.minSpeed / speed);
    } else if (speed > speedLimit) {
        velocity.multiplyScalar(speedLimit / speed);
    }
}

// ==================================================
// UPDATE
// Subpassos evitam que a bola rápida atravesse um boneco num único frame.
// ==================================================

const UP = new THREE.Vector3(0, 1, 0);
const startPosition = new THREE.Vector3();
const displacement = new THREE.Vector3();
const rollAxis = new THREE.Vector3();
const rollRotation = new THREE.Quaternion();

// Rolamento sem deslizar: a bola gira em torno do eixo horizontal
// perpendicular ao deslocamento (UP × deslocamento), de um ângulo igual à
// distância percorrida dividida pelo raio. A rotação é aplicada com
// quaternion em torno de um eixo FIXO do mundo (premultiply); acumular
// rotation.x/rotation.z separados faria cada giro acontecer em torno de um
// eixo já inclinado pelo outro, e a bola "tombaria" em direções aleatórias.
function rollBall(ball, radius) {
    displacement.subVectors(ball.position, startPosition).setY(0);
    const distance = displacement.length();
    if (distance < 1e-6) return;

    rollAxis.crossVectors(UP, displacement).normalize();
    rollRotation.setFromAxisAngle(rollAxis, distance / radius);
    ball.quaternion.premultiply(rollRotation);
}

// A haste gira bastante num frame durante o roletão: em cada subpasso a
// rotação é interpolada entre o frame anterior e o atual, para o pé passar
// por todas as posições intermediárias e não atravessar a bola.
const targetRotations = [];

function rotationSteps(rodLines) {
    let maxDelta = 0;
    rodLines.forEach((line, i) => {
        targetRotations[i] = line.rotation.z;
        maxDelta = Math.max(maxDelta, Math.abs(line.rotation.z - line.userData.previousRotation));
    });
    return Math.ceil(maxDelta / BALL_PHYSICS.maxRotationStep);
}

function setRodRotations(rodLines, t) {
    rodLines.forEach((line, i) => {
        const previous = line.userData.previousRotation;
        line.rotation.z = previous + (targetRotations[i] - previous) * t;
    });
}

export function updateBall(ball, velocity, rodLines, dt, onGoal) {
    const { radius, friction } = ball.userData;
    const ballSteps = Math.ceil((velocity.length() * dt) / (radius * 0.5));
    const steps = Math.min(16, Math.max(1, ballSteps, rotationSteps(rodLines)));
    const stepDt = dt / steps;

    for (let i = 0; i < steps; i++) {
        setRodRotations(rodLines, (i + 1) / steps);
        startPosition.copy(ball.position);
        ball.position.addScaledVector(velocity, stepDt);
        velocity.multiplyScalar(Math.exp(-friction * 0.5 * stepDt));

        collideWithPlayers(ball, velocity, rodLines);
        if (collideWithWalls(ball, velocity, onGoal)) {
            setRodRotations(rodLines, 1);
            return;
        }
        clampSpeed(velocity);

        // Gira pelo deslocamento real deste subpasso (já com colisões)
        rollBall(ball, radius);
    }

    ball.position.y = radius;
}
