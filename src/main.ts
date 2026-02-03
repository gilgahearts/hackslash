import './style.css'

type Vec2 = { x: number; y: number }

type Enemy = {
  id: number
  pos: Vec2
  vel: Vec2
  hp: number
  maxHp: number
  radius: number
  alive: boolean
}

type WaveStats = {
  index: number
  kills: number
  chains: number
  dps: number
}

type Weapon = {
  name: string
  description: string
  damage: number
  interval: number
  chainRadius: number
  chainSpread: number
  chainFalloff: number
}

const DEBUG = false
const WAVE_DURATION = 30
const MAX_ENEMIES = 180
const SPAWN_PER_SECOND = 6
const ENEMY_SPEED = 22
const PLAYER_SPEED = 140
const PLAYER_MAX_HP = 120
const PLAYER_START_LIVES = 3
const PLAYER_RADIUS = 16
const ENEMY_CONTACT_DAMAGE = 12
const DAMAGE_COOLDOWN = 0.7
const RESPAWN_GRACE = 2.5

const WEAPONS: Weapon[] = [
  {
    name: 'スパークブレード',
    description: '軽量な近接ブレード。素早く切り裂く。',
    damage: 8,
    interval: 0.32,
    chainRadius: 80,
    chainSpread: 2,
    chainFalloff: 0.6,
  },
  {
    name: 'トリプルノヴァ',
    description: '光弾が弧を描き、連鎖範囲が拡大。',
    damage: 10,
    interval: 0.28,
    chainRadius: 100,
    chainSpread: 2,
    chainFalloff: 0.65,
  },
  {
    name: 'バーストランス',
    description: '一撃が重く、連鎖回数が増える。',
    damage: 13,
    interval: 0.36,
    chainRadius: 90,
    chainSpread: 3,
    chainFalloff: 0.7,
  },
  {
    name: 'レイヴンボルト',
    description: '高出力の電撃で蒸発を加速。',
    damage: 16,
    interval: 0.3,
    chainRadius: 120,
    chainSpread: 3,
    chainFalloff: 0.75,
  },
]

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('app element not found')

app.innerHTML = `
  <div class="game-root">
    <canvas id="game" aria-label="hacks and slash prototype"></canvas>
    <div id="weapon-modal" class="weapon-modal is-hidden" role="dialog" aria-modal="true">
      <div class="weapon-modal__content">
        <p class="weapon-modal__subtitle">WAVE終了</p>
        <h2 id="weapon-title" class="weapon-modal__title">武器を選択</h2>
        <div id="weapon-options" class="weapon-modal__options"></div>
      </div>
    </div>
  </div>
`

const canvas = document.querySelector<HTMLCanvasElement>('#game')
if (!canvas) throw new Error('canvas element not found')
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('2d context not found')

const weaponModal = document.querySelector<HTMLDivElement>('#weapon-modal')
const weaponOptions = document.querySelector<HTMLDivElement>('#weapon-options')
if (!weaponModal || !weaponOptions) {
  throw new Error('weapon modal element not found')
}

const state = {
  time: 0,
  waveTime: 0,
  waveIndex: 1,
  waveKills: 0,
  waveChains: 0,
  lastWave: null as WaveStats | null,
  enemies: [] as Enemy[],
  enemyId: 0,
  attackTimer: 0,
  chainPulse: 0,
  weaponIndex: 0,
  weaponChoices: [] as number[],
  weaponNoticeTimer: 0,
  lastWeaponName: '',
  spawnAcc: 0,
  paused: false,
  gameOver: false,
  player: {
    pos: { x: 0, y: 0 },
    target: { x: 0, y: 0 },
    hp: PLAYER_MAX_HP,
    maxHp: PLAYER_MAX_HP,
    lives: PLAYER_START_LIVES,
    invulnerable: 0,
  },
  input: {
    active: false,
  },
}

const resize = () => {
  const { innerWidth, innerHeight, devicePixelRatio } = window
  canvas.width = Math.floor(innerWidth * devicePixelRatio)
  canvas.height = Math.floor(innerHeight * devicePixelRatio)
  canvas.style.width = `${innerWidth}px`
  canvas.style.height = `${innerHeight}px`
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
}

resize()
window.addEventListener('resize', resize)

const setTarget = (clientX: number, clientY: number) => {
  const rect = canvas.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  state.player.target = { x, y }
}

canvas.addEventListener('pointerdown', (event) => {
  state.input.active = true
  setTarget(event.clientX, event.clientY)
})

canvas.addEventListener('pointermove', (event) => {
  if (!state.input.active) return
  setTarget(event.clientX, event.clientY)
})

canvas.addEventListener('pointerup', () => {
  state.input.active = false
})

canvas.addEventListener('pointerleave', () => {
  state.input.active = false
})

const rand = (min: number, max: number) => min + Math.random() * (max - min)
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))
const length = (v: Vec2) => Math.hypot(v.x, v.y)
const shuffle = <T,>(items: T[]) => {
  const array = [...items]
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[array[i], array[j]] = [array[j], array[i]]
  }
  return array
}

const spawnEnemy = () => {
  if (state.enemies.length >= MAX_ENEMIES) return
  const angle = rand(0, Math.PI * 2)
  const distance = rand(220, 360)
  const pos = {
    x: state.player.pos.x + Math.cos(angle) * distance,
    y: state.player.pos.y + Math.sin(angle) * distance,
  }
  const hp = rand(8, 18)
  state.enemies.push({
    id: state.enemyId++,
    pos,
    vel: { x: 0, y: 0 },
    hp,
    maxHp: hp,
    radius: rand(6, 11),
    alive: true,
  })
}

const removeDead = () => {
  state.enemies = state.enemies.filter((enemy) => enemy.alive)
}

const killEnemy = (enemy: Enemy, overkill: number) => {
  if (!enemy.alive) return
  enemy.alive = false
  state.waveKills += 1
  if (overkill > 0) {
    triggerChain(enemy.pos, overkill, 0)
  }
}

const triggerChain = (origin: Vec2, power: number, depth: number) => {
  const weapon = WEAPONS[state.weaponIndex]
  if (power <= 0 || depth > weapon.chainSpread) return
  state.waveChains += 1
  state.chainPulse = Math.min(1, state.chainPulse + 0.25)
  const candidates = state.enemies
    .filter((enemy) => enemy.alive)
    .map((enemy) => ({
      enemy,
      dist: Math.hypot(enemy.pos.x - origin.x, enemy.pos.y - origin.y),
    }))
    .filter((entry) => entry.dist <= weapon.chainRadius)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 4)

  for (const { enemy } of candidates) {
    const damage = power * rand(0.5, 0.9)
    enemy.hp -= damage
    if (enemy.hp <= 0) {
      killEnemy(enemy, Math.max(0, damage + enemy.hp) * weapon.chainFalloff)
    }
  }
}

const attackNearest = () => {
  if (state.enemies.length === 0) return
  let nearest: Enemy | null = null
  let nearestDist = Infinity
  for (const enemy of state.enemies) {
    if (!enemy.alive) continue
    const dist = Math.hypot(
      enemy.pos.x - state.player.pos.x,
      enemy.pos.y - state.player.pos.y,
    )
    if (dist < nearestDist) {
      nearestDist = dist
      nearest = enemy
    }
  }
  if (!nearest) return
  const weapon = WEAPONS[state.weaponIndex]
  const damage = weapon.damage + rand(0, 4)
  nearest.hp -= damage
  if (nearest.hp <= 0) {
    killEnemy(nearest, Math.max(0, damage + nearest.hp))
  }
}

const updatePlayer = (dt: number) => {
  if (state.gameOver) return
  const direction = {
    x: state.player.target.x - state.player.pos.x,
    y: state.player.target.y - state.player.pos.y,
  }
  const dist = length(direction)
  if (dist < 1) return
  const speed = PLAYER_SPEED * dt
  const factor = Math.min(1, speed / dist)
  state.player.pos.x += direction.x * factor
  state.player.pos.y += direction.y * factor
}

const handlePlayerDamage = (damage: number) => {
  if (state.player.invulnerable > 0 || state.gameOver) return
  state.player.hp = Math.max(0, state.player.hp - damage)
  state.player.invulnerable = DAMAGE_COOLDOWN
  if (state.player.hp <= 0) {
    state.player.lives = Math.max(0, state.player.lives - 1)
    if (state.player.lives === 0) {
      state.gameOver = true
      return
    }
    state.player.hp = state.player.maxHp
    state.player.invulnerable = RESPAWN_GRACE
    state.enemies = []
  }
}

const updateEnemies = (dt: number) => {
  if (state.gameOver) return
  for (const enemy of state.enemies) {
    if (!enemy.alive) continue
    const direction = {
      x: state.player.pos.x - enemy.pos.x,
      y: state.player.pos.y - enemy.pos.y,
    }
    const dist = length(direction) || 1
    const speed = ENEMY_SPEED + rand(-4, 8)
    enemy.vel.x = (direction.x / dist) * speed
    enemy.vel.y = (direction.y / dist) * speed
    enemy.pos.x += enemy.vel.x * dt
    enemy.pos.y += enemy.vel.y * dt

    const contactDist = Math.hypot(
      enemy.pos.x - state.player.pos.x,
      enemy.pos.y - state.player.pos.y,
    )
    if (contactDist <= enemy.radius + PLAYER_RADIUS + 2) {
      handlePlayerDamage(ENEMY_CONTACT_DAMAGE)
    }
  }
}

const updateWave = (dt: number) => {
  state.waveTime += dt
  if (state.waveTime >= WAVE_DURATION) {
    const dps = state.waveKills / state.waveTime
    state.lastWave = {
      index: state.waveIndex,
      kills: state.waveKills,
      chains: state.waveChains,
      dps,
    }
    openWeaponSelection()
  }
}

const update = (dt: number) => {
  if (state.paused) return
  state.time += dt
  if (state.gameOver) {
    state.player.invulnerable = Math.max(0, state.player.invulnerable - dt)
    return
  }
  updateWave(dt)
  updatePlayer(dt)
  updateEnemies(dt)

  state.attackTimer -= dt
  if (state.attackTimer <= 0) {
    state.attackTimer = WEAPONS[state.weaponIndex].interval
    attackNearest()
  }

  state.spawnAcc += SPAWN_PER_SECOND * dt
  while (state.spawnAcc >= 1) {
    spawnEnemy()
    state.spawnAcc -= 1
  }

  state.chainPulse = Math.max(0, state.chainPulse - dt * 0.7)
  state.weaponNoticeTimer = Math.max(0, state.weaponNoticeTimer - dt)

  removeDead()
}

const drawBackground = () => {
  ctx.fillStyle = '#0c0d12'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
}

const drawArena = () => {
  const gradient = ctx.createRadialGradient(
    state.player.pos.x,
    state.player.pos.y,
    20,
    state.player.pos.x,
    state.player.pos.y,
    320,
  )
  gradient.addColorStop(0, 'rgba(80, 115, 255, 0.15)')
  gradient.addColorStop(1, 'rgba(80, 115, 255, 0)')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(state.player.pos.x, state.player.pos.y, 320, 0, Math.PI * 2)
  ctx.fill()
}

const drawPlayer = () => {
  const blink = state.player.invulnerable > 0 && Math.floor(state.time * 10) % 2
  ctx.fillStyle = blink ? 'rgba(142, 246, 255, 0.4)' : '#8ef6ff'
  ctx.beginPath()
  ctx.arc(
    state.player.pos.x,
    state.player.pos.y,
    PLAYER_RADIUS,
    0,
    Math.PI * 2,
  )
  ctx.fill()
  ctx.strokeStyle = 'rgba(142, 246, 255, 0.4)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(state.player.pos.x, state.player.pos.y, 20, 0, Math.PI * 2)
  ctx.stroke()
}

const drawEnemies = () => {
  for (const enemy of state.enemies) {
    if (!enemy.alive) continue
    const healthRatio = clamp(enemy.hp / enemy.maxHp, 0, 1)
    ctx.fillStyle = `rgba(255, 90, 90, ${0.4 + healthRatio * 0.6})`
    ctx.beginPath()
    ctx.arc(enemy.pos.x, enemy.pos.y, enemy.radius, 0, Math.PI * 2)
    ctx.fill()
  }
}

const drawChainPulse = () => {
  if (state.chainPulse <= 0) return
  ctx.strokeStyle = `rgba(120, 180, 255, ${state.chainPulse})`
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(
    state.player.pos.x,
    state.player.pos.y,
    60 + state.chainPulse * 60,
    0,
    Math.PI * 2,
  )
  ctx.stroke()
}

const drawHud = () => {
  ctx.fillStyle = '#e6e7ff'
  ctx.font = '14px sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`WAVE ${state.waveIndex}`, 16, 24)
  ctx.fillText(
    `TIME ${state.waveTime.toFixed(1)} / ${WAVE_DURATION}s`,
    16,
    44,
  )
  ctx.fillText(`蒸発 ${state.waveKills}`, 16, 64)
  ctx.fillText(`CHAIN ${state.waveChains}`, 16, 84)

  const hpBarWidth = 140
  const hpBarHeight = 8
  const hpRatio = clamp(state.player.hp / state.player.maxHp, 0, 1)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'
  ctx.fillRect(16, 96, hpBarWidth, hpBarHeight)
  ctx.fillStyle = '#8ef6ff'
  ctx.fillRect(16, 96, hpBarWidth * hpRatio, hpBarHeight)
  ctx.fillStyle = '#f0f3ff'
  ctx.fillText(
    `HP ${Math.ceil(state.player.hp)} / ${state.player.maxHp}`,
    16,
    122,
  )
  ctx.fillText(`LIFE ${state.player.lives}`, 16, 142)

  if (state.lastWave) {
    ctx.fillStyle = 'rgba(30, 34, 48, 0.7)'
    ctx.fillRect(16, 154, 210, 78)
    ctx.fillStyle = '#f0f3ff'
    ctx.fillText(`前回W${state.lastWave.index}`, 24, 176)
    ctx.fillText(`蒸発 ${state.lastWave.kills}`, 24, 196)
    ctx.fillText(`CHAIN ${state.lastWave.chains}`, 24, 216)
    ctx.fillText(`KPS ${state.lastWave.dps.toFixed(1)}`, 24, 236)
  }

  const currentWeapon = WEAPONS[state.weaponIndex]
  ctx.fillStyle = '#f3f4ff'
  ctx.textAlign = 'left'
  ctx.fillText(`武器: ${currentWeapon.name}`, 16, 206)
  ctx.fillStyle = '#b7bbff'
  ctx.fillText(currentWeapon.description, 16, 224)

  if (state.weaponNoticeTimer > 0) {
    ctx.fillStyle = '#ffe6a3'
    ctx.font = '16px sans-serif'
    const noticeText = state.lastWeaponName
      ? `新武器獲得: ${state.lastWeaponName}`
      : '新武器はこれ以上ありません'
    ctx.fillText(noticeText, 16, 252)
    ctx.font = '14px sans-serif'
  }

  if (DEBUG) {
    ctx.fillStyle = '#00ffb7'
    ctx.fillText(`ENEMIES ${state.enemies.length}`, 16, canvas.height - 16)
  }

  ctx.fillStyle = '#cdd1ff'
  ctx.textAlign = 'right'
  ctx.fillText('タップ/ドラッグで移動', canvas.width - 16, 24)
  if (state.gameOver) {
    ctx.textAlign = 'center'
    ctx.fillStyle = 'rgba(12, 13, 18, 0.7)'
    ctx.fillRect(0, canvas.height / 2 - 80, canvas.width, 160)
    ctx.fillStyle = '#ffb3b3'
    ctx.font = '32px sans-serif'
    ctx.fillText('GAME OVER', canvas.width / 2, canvas.height / 2 - 10)
    ctx.fillStyle = '#e6e7ff'
    ctx.font = '16px sans-serif'
    ctx.fillText('再起動でリトライ', canvas.width / 2, canvas.height / 2 + 24)
  }
}

const draw = () => {
  drawBackground()
  drawArena()
  drawChainPulse()
  drawEnemies()
  drawPlayer()
  drawHud()
}

let last = performance.now()
state.player.pos = { x: window.innerWidth / 2, y: window.innerHeight / 2 }
state.player.target = { ...state.player.pos }

const openWeaponSelection = () => {
  state.paused = true
  state.weaponChoices = [
    state.weaponIndex,
    ...shuffle(
      WEAPONS.map((_, index) => index).filter(
        (index) => index !== state.weaponIndex,
      ),
    ).slice(0, 2),
  ]
  weaponOptions.innerHTML = ''
  for (const index of state.weaponChoices) {
    const weapon = WEAPONS[index]
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'weapon-modal__button'
    button.innerHTML = `
      <div class="weapon-modal__name">${weapon.name}</div>
      <div class="weapon-modal__desc">${weapon.description}</div>
      <div class="weapon-modal__stats">威力 ${weapon.damage} / 連鎖 ${weapon.chainSpread}</div>
    `
    button.addEventListener('click', () => selectWeapon(index))
    weaponOptions.appendChild(button)
  }
  weaponModal.classList.remove('is-hidden')
}

const selectWeapon = (index: number) => {
  state.weaponIndex = index
  state.lastWeaponName = WEAPONS[index].name
  state.weaponNoticeTimer = 4
  state.waveIndex += 1
  state.waveTime = 0
  state.waveKills = 0
  state.waveChains = 0
  state.spawnAcc = 0
  state.enemies = []
  state.paused = false
  weaponModal.classList.add('is-hidden')
}

const loop = (now: number) => {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  update(dt)
  draw()
  requestAnimationFrame(loop)
}

requestAnimationFrame(loop)
