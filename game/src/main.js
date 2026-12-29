// Button & Broom — an original top-down curling game.
// You (red) play a 4-end match against the house skip (yellow), 6 stones each
// per end. Aim with the mouse, hold SPACE (or mouse) to charge weight, release
// to deliver, Q/E set the turn, and sweep with S / mouse wiggle while the
// stone runs to carry it farther and straighter.
import { ensureAudio, setRumble, click, swish, chime } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width, H = canvas.height;

// ---- sheet geometry (pixels) ----
const SHEET = { x: 46, y: 92, w: 880, h: 540 };
const CENTRE_Y = SHEET.y + SHEET.h / 2;
const HACK_X = SHEET.x + 96;                 // delivery point
const HOUSE_X = SHEET.x + SHEET.w - 168;     // tee / button
const HOUSE_R = 150;                          // 12-foot ring radius
const STONE_R = 17;
const HOG_X = SHEET.x + SHEET.w - 330;        // far hog line
const BACK_X = HOUSE_X + HOUSE_R + 34;        // back line
const FRICTION = 62;                          // px/s^2 on clean ice
const SWEEP_FRICTION = 30;                    // while sweeping
const CURL = 16;                              // lateral accel at full turn
const MAX_SPEED = 560;

const TEAMS = [
  { name: 'YOU', colour: '#c62f3b', dark: '#8e1f29', light: '#e85d68' },
  { name: 'HOUSE', colour: '#e8a812', dark: '#a97808', light: '#f6c84c' },
];
const STONES_PER_END = 6;
const ENDS = 4;

// ---- state ----
let phase = 'title'; // title | aim | charge | run | ai-think | end-done | match-done
let stones = [];     // {x,y,vx,vy,team,spin,alive,trail:[{x,y,a}]}
let end = 1, hammer = 0;             // team with last stone this end
let score = [0, 0], endScores = [];  // endScores[i] = [red, yellow]
let thrown = [0, 0];
let turn = 0;                        // team to throw
let aimY = CENTRE_Y;                 // aim point on the house line
let weight = 0, weightDir = 1;       // charge 0..1
let spin = 1;                        // -1 in-turn, +1 out-turn (curls down/up)
let sweeping = false, sweepHeat = 0; // brush trail intensity
let message = '', messageUntil = 0;
let aiTimer = 0, aiPlan = null;
let mouse = { x: HOUSE_X, y: CENTRE_Y, down: false, lastX: 0 };
let keys = {};
let lastTime = performance.now();
let shotMode = new URLSearchParams(location.search).get('shot');

function say(text, seconds = 2.6) {
  message = text;
  messageUntil = performance.now() + seconds * 1000;
}

function newMatch() {
  score = [0, 0]; endScores = []; end = 1; hammer = 0;
  newEnd();
}

function newEnd() {
  stones = []; thrown = [0, 0];
  turn = 1 - hammer; // non-hammer throws first
  phase = 'aim';
  say(`End ${end} of ${ENDS} — ${hammer === 0 ? 'you hold' : 'house holds'} the hammer`, 3);
  maybeAi();
}

function stonesLeft(team) { return STONES_PER_END - thrown[team]; }

function maybeAi() {
  if (phase === 'aim' && turn === 1) {
    phase = 'ai-think';
    aiTimer = 0.9 + Math.random() * 0.7;
    aiPlan = planAiShot();
  }
}

// The house skip: draw to the button when the house is empty or yellow is
// counting, otherwise hit the best red stone. Skill scales with the end.
function planAiShot() {
  const live = stones.filter(s => s.alive);
  const inHouse = live.filter(s => dist(s.x, s.y, HOUSE_X, CENTRE_Y) < HOUSE_R + STONE_R)
    .sort((a, b) => dist(a.x, a.y, HOUSE_X, CENTRE_Y) - dist(b.x, b.y, HOUSE_X, CENTRE_Y));
  const skill = 0.55 + end * 0.09; // gets sharper late
  const err = (1 - skill) * 46;
  let targetX = HOUSE_X + (Math.random() - 0.5) * err;
  let targetY = CENTRE_Y + (Math.random() - 0.5) * err;
  let power = speedForDistance(targetX - HACK_X);
  const bestRed = inHouse.find(s => s.team === 0);
  const counting = countScore().team;
  if (bestRed && counting === 0 && Math.random() < 0.75) {
    targetX = bestRed.x; targetY = bestRed.y;
    power = speedForDistance(targetX - HACK_X) * 1.32; // takeout weight
  }
  const angle = Math.atan2(targetY - CENTRE_Y, targetX - HACK_X);
  return { angle, power: Math.min(MAX_SPEED, power), spin: Math.random() < 0.5 ? -1 : 1 };
}

function speedForDistance(d) {
  // v^2 = 2 * a * d, with a little extra so the stone settles, not dies short.
  return Math.sqrt(2 * FRICTION * Math.max(60, d)) * 1.015;
}

function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }

function deliver(team, angle, power, spinDir) {
  stones.push({
    x: HACK_X, y: CENTRE_Y,
    vx: Math.cos(angle) * power, vy: Math.sin(angle) * power,
    team, spin: spinDir, alive: true, trail: [], delivered: true,
  });
  thrown[team]++;
  phase = 'run';
  sweeping = false; sweepHeat = 0;
}

function playerAngle() {
  return Math.atan2(aimY - CENTRE_Y, HOUSE_X - HACK_X);
}

function playerPower() {
  return 210 + weight * (MAX_SPEED - 210);
}

// ---- physics ----
function stepPhysics(dt) {
  let anyMoving = false;
  let fastest = 0;
  for (const s of stones) {
    if (!s.alive) continue;
    const speed = Math.hypot(s.vx, s.vy);
    if (speed > 0) {
      anyMoving = true;
      fastest = Math.max(fastest, speed);
      // Curl: lateral acceleration grows as the stone slows (the classic hook).
      const isDelivered = s === stones[stones.length - 1] && phase === 'run';
      const sweepingNow = isDelivered && sweeping && s.x < BACK_X;
      const friction = sweepingNow ? SWEEP_FRICTION : FRICTION;
      const curlAmt = CURL * Math.max(0, 1 - speed / 420) * (sweepingNow ? 0.35 : 1);
      const px = -s.vy / speed, py = s.vx / speed; // left normal
      s.vx += px * curlAmt * s.spin * dt;
      s.vy += py * curlAmt * s.spin * dt;
      const dec = friction * dt;
      if (dec >= speed) { s.vx = 0; s.vy = 0; }
      else { s.vx -= (s.vx / speed) * dec; s.vy -= (s.vy / speed) * dec; }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (sweepingNow && speed > 40) {
        s.trail.push({ x: s.x + STONE_R * 0.9, y: s.y, a: 0.55 });
        if (s.trail.length > 90) s.trail.shift();
      }
      // Out of play: past the back line, off the sides, or short of the hog
      // line once it stops (handled when everything settles).
      if (s.x > BACK_X + STONE_R || s.y < SHEET.y - 6 || s.y > SHEET.y + SHEET.h + 6) {
        s.alive = false; s.vx = 0; s.vy = 0;
      }
    }
    for (const t of s.trail) t.a -= dt * 0.16;
    s.trail = s.trail.filter(t => t.a > 0.02);
  }
  // Stone-stone collisions: equal mass, slightly lossy.
  for (let i = 0; i < stones.length; i++) {
    for (let j = i + 1; j < stones.length; j++) {
      const a = stones[i], b = stones[j];
      if (!a.alive || !b.alive) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d === 0 || d >= STONE_R * 2) continue;
      const nx = dx / d, ny = dy / d;
      const overlap = (STONE_R * 2 - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
      const along = rvx * nx + rvy * ny;
      if (along < 0) {
        const impulse = -along * 0.94;
        a.vx -= impulse * nx; a.vy -= impulse * ny;
        b.vx += impulse * nx; b.vy += impulse * ny;
        click(Math.min(1, -along / 320));
      }
    }
  }
  setRumble(anyMoving ? fastest / MAX_SPEED * 0.2 : 0);
  return anyMoving;
}

function settleTurn() {
  // Remove stones that never crossed the hog line (and touched nothing).
  for (const s of stones) {
    if (s.alive && s.x + STONE_R < HOG_X) s.alive = false;
  }
  if (thrown[0] >= STONES_PER_END && thrown[1] >= STONES_PER_END) {
    finishEnd();
    return;
  }
  turn = 1 - turn;
  if (stonesLeft(turn) === 0) turn = 1 - turn;
  phase = 'aim';
  weight = 0;
  maybeAi();
}

function countScore() {
  const inHouse = stones.filter(s => s.alive &&
    dist(s.x, s.y, HOUSE_X, CENTRE_Y) < HOUSE_R + STONE_R * 0.4)
    .sort((a, b) => dist(a.x, a.y, HOUSE_X, CENTRE_Y) - dist(b.x, b.y, HOUSE_X, CENTRE_Y));
  if (!inHouse.length) return { team: -1, points: 0, counting: [] };
  const team = inHouse[0].team;
  const counting = [];
  for (const s of inHouse) {
    if (s.team !== team) break;
    counting.push(s);
  }
  return { team, points: counting.length, counting };
}

function finishEnd() {
  const { team, points } = countScore();
  const row = [0, 0];
  if (team >= 0) { row[team] = points; score[team] += points; hammer = 1 - team; }
  else hammer = 1 - hammer; // blank end: hammer passes in this house rule
  endScores.push(row);
  chime(team === 0);
  phase = end >= ENDS ? 'match-done' : 'end-done';
  say(team < 0 ? 'Blank end — no score' :
    `${TEAMS[team].name} scores ${points}`, 4);
}

// ---- rendering ----
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawSheet() {
  // Arena backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#12263f'); bg.addColorStop(1, '#0a1626');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // Ice
  const ice = ctx.createLinearGradient(SHEET.x, 0, SHEET.x + SHEET.w, 0);
  ice.addColorStop(0, '#dceef7'); ice.addColorStop(0.55, '#eef7fc'); ice.addColorStop(1, '#d4e9f4');
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 14);
  ctx.fillStyle = ice; ctx.fill();
  ctx.save();
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 14); ctx.clip();
  // Pebble sparkle, deterministic so it does not shimmer
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let i = 0; i < 260; i++) {
    const px = SHEET.x + ((i * 337) % SHEET.w);
    const py = SHEET.y + ((i * 197) % SHEET.h);
    ctx.fillRect(px, py, 2, 2);
  }
  // Centre line and sidelines
  ctx.strokeStyle = 'rgba(70,120,160,0.35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(SHEET.x, CENTRE_Y); ctx.lineTo(SHEET.x + SHEET.w, CENTRE_Y); ctx.stroke();
  // Hog line and back line
  ctx.fillStyle = 'rgba(198,47,59,0.75)';
  ctx.fillRect(HOG_X - 3, SHEET.y, 6, SHEET.h);
  ctx.fillStyle = 'rgba(70,120,160,0.55)';
  ctx.fillRect(BACK_X, SHEET.y, 3, SHEET.h);
  // Hack
  ctx.fillStyle = '#33506e';
  ctx.fillRect(HACK_X - 26, CENTRE_Y - 16, 10, 32);
  // The house: 12 / 8 / 4 foot rings and the button
  const rings = [
    [HOUSE_R, '#2e6fb7'], [HOUSE_R * 0.72, '#f4fafd'],
    [HOUSE_R * 0.46, '#c62f3b'], [HOUSE_R * 0.2, '#f4fafd'],
  ];
  for (const [r, colour] of rings) {
    ctx.beginPath(); ctx.arc(HOUSE_X, CENTRE_Y, r, 0, Math.PI * 2);
    ctx.fillStyle = colour; ctx.fill();
  }
  ctx.beginPath(); ctx.arc(HOUSE_X, CENTRE_Y, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#22303f'; ctx.fill();
  // Tee line
  ctx.strokeStyle = 'rgba(34,48,63,0.35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(HOUSE_X, SHEET.y + 18); ctx.lineTo(HOUSE_X, SHEET.y + SHEET.h - 18); ctx.stroke();
  ctx.restore();
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 14);
  ctx.strokeStyle = 'rgba(160,200,230,0.6)'; ctx.lineWidth = 2; ctx.stroke();
  // Labels
  ctx.fillStyle = 'rgba(220,238,248,0.85)';
  ctx.font = '600 13px Georgia, serif'; ctx.textAlign = 'center';
  ctx.fillText('HOG LINE', HOG_X, SHEET.y - 12);
  ctx.fillText('THE HOUSE', HOUSE_X, SHEET.y - 12);
  ctx.fillText('HACK', HACK_X, SHEET.y - 12);
}

function drawStone(s, highlight) {
  // Brush trail first, under the stone
  for (const t of s.trail) {
    ctx.beginPath();
    ctx.ellipse(t.x, t.y, 26, 15, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${t.a * 0.75})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(120,170,205,${t.a * 0.8})`;
    ctx.lineWidth = 1.4; ctx.stroke();
  }
  ctx.beginPath();
  ctx.ellipse(s.x + 3, s.y + 5, STONE_R, STONE_R * 0.82, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(30,60,90,0.28)'; ctx.fill();
  const body = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#f2f5f7'); body.addColorStop(0.7, '#c3ccd4'); body.addColorStop(1, '#8d99a5');
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2);
  ctx.fillStyle = body; ctx.fill();
  ctx.strokeStyle = 'rgba(70,85,100,0.7)'; ctx.lineWidth = 1.4; ctx.stroke();
  // Coloured handle band
  const team = TEAMS[s.team];
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.62, 0, Math.PI * 2);
  ctx.fillStyle = team.colour; ctx.fill();
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.62, 0, Math.PI * 2);
  ctx.strokeStyle = team.dark; ctx.lineWidth = 2; ctx.stroke();
  // Handle grip, rotated by spin so the turn reads visually
  const a = (s.x * 0.02) * s.spin;
  ctx.save();
  ctx.translate(s.x, s.y); ctx.rotate(a);
  roundRect(-9, -3.4, 18, 6.8, 3.4);
  ctx.fillStyle = team.light; ctx.fill();
  ctx.strokeStyle = team.dark; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.restore();
  if (highlight) {
    ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R + 6, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,215,90,0.95)'; ctx.lineWidth = 3; ctx.stroke();
  }
}

function drawAimGuide() {
  if (phase !== 'aim' && phase !== 'charge') return;
  const angle = playerAngle();
  const power = phase === 'charge' ? playerPower() : speedForDistance(HOUSE_X - HACK_X);
  // Simulate the delivery to draw the predicted line, curl included.
  let x = HACK_X, y = CENTRE_Y;
  let vx = Math.cos(angle) * power, vy = Math.sin(angle) * power;
  ctx.save();
  ctx.setLineDash([7, 9]);
  ctx.strokeStyle = 'rgba(198,47,59,0.75)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x, y);
  const dt = 1 / 60;
  for (let i = 0; i < 700; i++) {
    const speed = Math.hypot(vx, vy);
    if (speed < 4) break;
    const curlAmt = CURL * Math.max(0, 1 - speed / 420);
    vx += (-vy / speed) * curlAmt * spin * dt;
    vy += (vx / speed) * curlAmt * spin * dt;
    const dec = FRICTION * dt;
    vx -= (vx / speed) * dec; vy -= (vy / speed) * dec;
    x += vx * dt; y += vy * dt;
    if (i % 4 === 0) ctx.lineTo(x, y);
    if (x > BACK_X) break;
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(x, y, STONE_R, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(198,47,59,0.9)'; ctx.lineWidth = 2.4; ctx.stroke();
  ctx.restore();
  // Broom target where the skip stands
  ctx.save();
  ctx.translate(HOUSE_X + 6, aimY);
  ctx.strokeStyle = '#7a4a21'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(26, -34); ctx.stroke();
  ctx.fillStyle = '#c62f3b';
  ctx.fillRect(-4, -4, 12, 20);
  ctx.restore();
}

function drawPanel() {
  const px = SHEET.x + SHEET.w + 22, pw = W - px - 24;
  roundRect(px, SHEET.y, pw, SHEET.h, 14);
  ctx.fillStyle = 'rgba(18,38,63,0.92)'; ctx.fill();
  ctx.strokeStyle = 'rgba(160,200,230,0.45)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f3e9cf';
  ctx.font = '700 25px Georgia, serif';
  ctx.fillText('BUTTON', px + pw / 2, SHEET.y + 40);
  ctx.fillText('& BROOM', px + pw / 2, SHEET.y + 68);
  ctx.font = 'italic 14px Georgia, serif';
  ctx.fillStyle = 'rgba(220,238,248,0.8)';
  ctx.fillText('a curling match', px + pw / 2, SHEET.y + 92);
  // End / hammer / score
  ctx.font = '700 19px Georgia, serif'; ctx.fillStyle = '#f3e9cf';
  ctx.fillText(`END ${Math.min(end, ENDS)} / ${ENDS}`, px + pw / 2, SHEET.y + 132);
  ctx.font = '15px Georgia, serif';
  ctx.fillStyle = TEAMS[hammer].light;
  ctx.fillText(`🔨 hammer: ${TEAMS[hammer].name}`, px + pw / 2, SHEET.y + 158);
  for (let t = 0; t < 2; t++) {
    const y = SHEET.y + 196 + t * 58;
    ctx.beginPath(); ctx.arc(px + 34, y - 8, 13, 0, Math.PI * 2);
    ctx.fillStyle = TEAMS[t].colour; ctx.fill();
    ctx.strokeStyle = TEAMS[t].dark; ctx.stroke();
    ctx.textAlign = 'left';
    ctx.font = '700 19px Georgia, serif'; ctx.fillStyle = '#eef6fb';
    ctx.fillText(TEAMS[t].name, px + 56, y);
    ctx.textAlign = 'right';
    ctx.font = '700 34px Georgia, serif';
    ctx.fillText(String(score[t]), px + pw - 22, y + 4);
    // Stones remaining as pips
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.beginPath();
      ctx.arc(px + 58 + i * 17, y + 20, 6, 0, Math.PI * 2);
      ctx.fillStyle = i < stonesLeft(t) ? TEAMS[t].light : 'rgba(255,255,255,0.16)';
      ctx.fill();
    }
    ctx.textAlign = 'center';
  }
  // Per-end scoreboard
  let y = SHEET.y + 330;
  ctx.font = '700 14px Georgia, serif'; ctx.fillStyle = 'rgba(220,238,248,0.85)';
  ctx.fillText('SCORE BY END', px + pw / 2, y);
  y += 22;
  ctx.font = '15px Georgia, serif';
  for (let i = 0; i < ENDS; i++) {
    const row = endScores[i];
    ctx.fillStyle = i + 1 === end && phase !== 'match-done' ? '#ffd75a' : 'rgba(238,246,251,0.85)';
    ctx.fillText(row ? `End ${i + 1}    ${row[0]} — ${row[1]}` : `End ${i + 1}    · — ·`, px + pw / 2, y);
    y += 22;
  }
  // Turn indicator
  y += 12;
  if (phase === 'aim' || phase === 'charge') {
    ctx.fillStyle = '#ffd75a'; ctx.font = '700 17px Georgia, serif';
    ctx.fillText('Your stone', px + pw / 2, y);
  } else if (phase === 'ai-think' || (phase === 'run' && turn === 1)) {
    ctx.fillStyle = TEAMS[1].light; ctx.font = '700 17px Georgia, serif';
    ctx.fillText('House is playing…', px + pw / 2, y);
  } else if (phase === 'run') {
    ctx.fillStyle = '#ffd75a'; ctx.font = '700 17px Georgia, serif';
    ctx.fillText(sweeping ? 'SWEEP! SWEEP!' : 'Stone running…', px + pw / 2, y);
  }
}

function drawBottomBar() {
  const y = SHEET.y + SHEET.h + 18;
  ctx.textAlign = 'left';
  ctx.font = '15px Georgia, serif';
  ctx.fillStyle = 'rgba(220,238,248,0.9)';
  let help = '';
  if (phase === 'title') help = 'Click or press ENTER to start the match';
  else if (phase === 'aim') help = 'Mouse: aim  ·  Q / E: turn (curl)  ·  Hold SPACE or mouse: charge weight';
  else if (phase === 'charge') help = 'Release to deliver — the dashed line shows where it should finish';
  else if (phase === 'run') help = 'Hold S or wiggle the mouse to sweep: carries farther, curls less';
  else if (phase === 'end-done') help = 'Click or press ENTER for the next end';
  else if (phase === 'match-done') help = 'Click or press ENTER to play again';
  ctx.fillText(help, SHEET.x, y + 22);
  // Weight meter
  if (phase === 'aim' || phase === 'charge') {
    const mx = SHEET.x, my = y + 34, mw = 420;
    roundRect(mx, my, mw, 16, 8);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fill();
    const grad = ctx.createLinearGradient(mx, 0, mx + mw, 0);
    grad.addColorStop(0, '#57b06a'); grad.addColorStop(0.62, '#e8c832'); grad.addColorStop(1, '#c62f3b');
    roundRect(mx, my, Math.max(16, mw * weight), 16, 8);
    ctx.fillStyle = grad; ctx.fill();
    ctx.fillStyle = 'rgba(220,238,248,0.9)';
    ctx.font = '13px Georgia, serif';
    ctx.fillText('WEIGHT', mx + mw + 14, my + 13);
    ctx.fillText(spin > 0 ? 'turn: out (curls ↓)' : 'turn: in (curls ↑)', mx + mw + 92, my + 13);
  }
  if (message && performance.now() < messageUntil) {
    ctx.textAlign = 'center';
    ctx.font = '700 30px Georgia, serif';
    const tw = ctx.measureText(message).width;
    roundRect(W / 2 - tw / 2 - 26, 26, tw + 52, 48, 24);
    ctx.fillStyle = 'rgba(10,22,38,0.82)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,215,90,0.7)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#f7efda';
    ctx.fillText(message, W / 2, 59);
  }
}

function drawTitle() {
  ctx.fillStyle = 'rgba(8,18,32,0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f7efda';
  ctx.font = '700 76px Georgia, serif';
  ctx.fillText('BUTTON & BROOM', W / 2, 238);
  ctx.font = 'italic 24px Georgia, serif';
  ctx.fillStyle = 'rgba(220,238,248,0.92)';
  ctx.fillText('Four ends against the house skip. Six stones each end.', W / 2, 286);
  ctx.fillText('Closest to the button scores — every stone closer than theirs counts.', W / 2, 320);
  ctx.font = '19px Georgia, serif';
  ctx.fillText('Aim with the mouse · Q/E for the turn · hold SPACE for weight · sweep with S', W / 2, 386);
  ctx.font = '700 26px Georgia, serif';
  ctx.fillStyle = '#ffd75a';
  ctx.fillText('Click or press ENTER to play', W / 2, 452);
}

function drawMatchDone() {
  ctx.fillStyle = 'rgba(8,18,32,0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f7efda';
  ctx.font = '700 62px Georgia, serif';
  const title = score[0] > score[1] ? 'YOU WIN THE MATCH' :
    score[0] < score[1] ? 'HOUSE WINS' : 'A DRAWN MATCH';
  ctx.fillText(title, W / 2, 268);
  ctx.font = '700 44px Georgia, serif';
  ctx.fillStyle = '#ffd75a';
  ctx.fillText(`${score[0]} — ${score[1]}`, W / 2, 338);
  ctx.font = '20px Georgia, serif';
  ctx.fillStyle = 'rgba(220,238,248,0.92)';
  ctx.fillText('Click or press ENTER to play again', W / 2, 412);
}

function render() {
  drawSheet();
  drawAimGuide();
  const counting = (phase === 'end-done' || phase === 'match-done') ? countScore().counting : [];
  const sorted = [...stones].filter(s => s.alive).sort((a, b) => a.y - b.y);
  for (const s of sorted) drawStone(s, counting.includes(s));
  drawPanel();
  drawBottomBar();
  if (phase === 'title') drawTitle();
  if (phase === 'match-done') drawMatchDone();
}

// ---- input & loop ----
function canvasPos(evt) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (evt.clientX - rect.left) * (W / rect.width),
    y: (evt.clientY - rect.top) * (H / rect.height),
  };
}

canvas.addEventListener('mousemove', (evt) => {
  const p = canvasPos(evt);
  const wiggle = Math.abs(p.x - mouse.lastX);
  mouse.lastX = p.x; mouse.x = p.x; mouse.y = p.y;
  if (phase === 'aim' || phase === 'charge') {
    aimY = Math.max(SHEET.y + 40, Math.min(SHEET.y + SHEET.h - 40, p.y));
  }
  if (phase === 'run' && turn === 0 && wiggle > 7) {
    sweeping = true; sweepHeat = 0.35;
    if (Math.random() < 0.4) swish();
  }
});

canvas.addEventListener('mousedown', (evt) => {
  ensureAudio();
  mouse.down = true;
  pressAction();
});
window.addEventListener('mouseup', () => {
  mouse.down = false;
  releaseAction();
});
window.addEventListener('keydown', (evt) => {
  keys[evt.code] = true;
  ensureAudio();
  if (evt.code === 'Space') { evt.preventDefault(); if (!evt.repeat) pressAction(); }
  if (evt.code === 'Enter' && !evt.repeat) pressAction();
  if (evt.code === 'KeyQ') spin = -1;
  if (evt.code === 'KeyE') spin = 1;
  if (evt.code === 'ArrowUp') aimY = Math.max(SHEET.y + 40, aimY - 8);
  if (evt.code === 'ArrowDown') aimY = Math.min(SHEET.y + SHEET.h - 40, aimY + 8);
});
window.addEventListener('keyup', (evt) => {
  keys[evt.code] = false;
  if (evt.code === 'Space') releaseAction();
});

function pressAction() {
  if (phase === 'title' || phase === 'match-done') { newMatch(); return; }
  if (phase === 'end-done') { end++; newEnd(); return; }
  if (phase === 'aim' && turn === 0) { phase = 'charge'; weight = 0; weightDir = 1; }
}

function releaseAction() {
  if (phase === 'charge' && turn === 0) {
    deliver(0, playerAngle(), playerPower(), spin);
  }
}

function update(dt) {
  if (phase === 'charge') {
    weight += weightDir * dt * 0.85;
    if (weight >= 1) { weight = 1; weightDir = -1; }
    if (weight <= 0) { weight = 0; weightDir = 1; }
  }
  if (phase === 'ai-think') {
    aiTimer -= dt;
    if (aiTimer <= 0 && aiPlan) {
      deliver(1, aiPlan.angle, aiPlan.power, aiPlan.spin);
      aiPlan = null;
    }
  }
  if (phase === 'run') {
    if (turn === 0 && (keys['KeyS'] || keys['ArrowDown'] && mouse.down)) {
      if (!sweeping && Math.random() < 0.5) swish();
      sweeping = true; sweepHeat = 0.3;
    }
    sweepHeat -= dt;
    if (sweepHeat <= 0 && !keys['KeyS']) sweeping = false;
    // Sub-step so fast stones cannot tunnel through each other.
    let moving = false;
    const steps = 4;
    for (let i = 0; i < steps; i++) moving = stepPhysics(dt / steps) || moving;
    if (!moving) { setRumble(0); settleTurn(); }
  } else {
    // Let trails fade between turns too.
    for (const s of stones) {
      for (const t of s.trail) t.a -= dt * 0.1;
      s.trail = s.trail.filter(t => t.a > 0.02);
    }
  }
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

// Screenshot staging: ?shot=title|play|sweep|score renders a real, seeded
// moment of the game (used by the maker to take the entry screenshots).
function stageShot(name) {
  newMatch();
  const place = (team, x, y, trail) => {
    const s = { x, y, vx: 0, vy: 0, team, spin: 1, alive: true, trail: trail || [] };
    stones.push(s); return s;
  };
  if (name === 'title') { phase = 'title'; return; }
  if (name === 'play') {
    end = 2; score = [3, 2]; endScores = [[2, 0]]; hammer = 1;
    place(0, HOUSE_X - 38, CENTRE_Y - 30);
    place(1, HOUSE_X + 52, CENTRE_Y + 44);
    place(0, HOUSE_X - 96, CENTRE_Y + 70);
    place(1, HOUSE_X - 140, CENTRE_Y - 96);
    thrown = [2, 2]; turn = 0; phase = 'aim';
    aimY = CENTRE_Y - 18; weight = 0.58; spin = 1;
    say('End 2 — draw to the button', 99);
  } else if (name === 'sweep') {
    end = 3; score = [4, 4]; endScores = [[2, 0], [2, 4]]; hammer = 0;
    place(1, HOUSE_X - 24, CENTRE_Y + 16);
    place(0, HOUSE_X + 66, CENTRE_Y - 58);
    place(1, HOUSE_X - 118, CENTRE_Y - 84);
    const running = place(0, HOG_X + 96, CENTRE_Y + 26);
    running.vx = 190; running.vy = -14;
    for (let i = 0; i < 26; i++) {
      running.trail.push({ x: running.x - i * 13, y: running.y + Math.sin(i * 0.7) * 7, a: 0.55 - i * 0.016 });
    }
    thrown = [3, 3]; turn = 0; phase = 'run'; sweeping = true; sweepHeat = 99;
    say('SWEEP! SWEEP!', 99);
  } else if (name === 'score') {
    end = 4; score = [6, 5]; endScores = [[2, 0], [2, 4], [2, 1]]; hammer = 0;
    place(0, HOUSE_X - 14, CENTRE_Y - 10);
    place(0, HOUSE_X + 44, CENTRE_Y + 38);
    place(1, HOUSE_X - 88, CENTRE_Y + 66);
    place(1, HOUSE_X + 96, CENTRE_Y - 72);
    place(0, HOUSE_X - 150, CENTRE_Y - 40);
    thrown = [6, 6];
    phase = 'end-done';
    say('YOU scores 2', 99);
  }
}

if (shotMode) stageShot(shotMode);
requestAnimationFrame(frame);
