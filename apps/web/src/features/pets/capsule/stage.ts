// The globe machine and the opening sequence are this app's own scene. The toon
// materials, ink pass and particles come from capsule-club-ui's engine (MIT),
// and the way the capsule lid swings open follows that project's demos.
import * as THREE from 'three'
import {
  FxStage,
  INK,
  InkPipeline,
  TIERS,
  holoTime,
  makeHoverShadow,
  makeSplitCapsule,
  roundedBox,
  styleSplitCapsule,
  toonMat,
  watchCanvasActive,
  type SplitCapsule,
} from 'capsule-club-ui/engine'

/** Shell palettes of the engine's five; rarity picks one and changes nothing else. */
export type CapsuleTier = 1 | 3 | 5

export interface StageHandle {
  /** Resolves once the capsule has opened, or at the deadline if drawing was paused. */
  play(tier: CapsuleTier, portrait: string | null): Promise<void>
  reset(): void
  setTone(color: string): void
  release(): void
}

const EYE = new THREE.Vector3(0, 0.9, 11)
const AIM = new THREE.Vector3(0, -0.1, 0)
const DOME = new THREE.Vector3(0, 0.72, 0)
const DOME_R = 1.42
const CREAM = { color: '#fff8ee', shade: '#d4c9ee', deepShade: '#988ac4' }

const DROP = 0.7
const RISE = 1.15
const SHAKE = 1.75
const OPEN = 2.3
const SHOWN = OPEN + 0.9
/** A paused canvas (hidden tab, scrolled away) must not hold the result back. */
const DEADLINE_MS = 4_500

const PILE: Array<[number, number, number, CapsuleTier]> = [
  [-0.7, -0.75, 0.25, 1],
  [0, -0.8, 0.3, 3],
  [0.7, -0.75, 0.25, 1],
  [-0.35, -0.72, -0.45, 1],
  [0.35, -0.72, -0.45, 5],
  [-0.95, -0.25, 0.15, 3],
  [-0.32, -0.27, 0.3, 1],
  [0.32, -0.25, 0.35, 1],
  [0.95, -0.25, 0.15, 3],
  [-0.6, -0.2, -0.4, 1],
  [0.05, -0.2, -0.45, 3],
  [0.62, -0.2, -0.4, 1],
  [-0.55, 0.27, 0.1, 1],
  [0.12, 0.3, 0.15, 5],
  [0.72, 0.27, 0.05, 1],
]

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))
const ease = (value: number): number => value * value * (3 - 2 * value)
const backOut = (value: number): number => 1 + 2.7 * (value - 1) ** 3 + 1.7 * (value - 1) ** 2

/** A point on the camera axis, so the capsule and the flat effects meet on screen. */
function onAxis(z: number): THREE.Vector3 {
  return EYE.clone().lerp(AIM, (EYE.z - z) / (EYE.z - AIM.z))
}

function tones(color: string): { color: string; shade: string; deepShade: string } {
  const base = new THREE.Color(color)
  return {
    color,
    shade: `#${base.clone().multiplyScalar(0.72).getHexString()}`,
    deepShade: `#${base.clone().multiplyScalar(0.5).getHexString()}`,
  }
}

function solid(geometry: THREE.BufferGeometry, look: { color: string; shade: string; deepShade: string }): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  return new THREE.Mesh(geometry, toonMat({ ...look, directShade: true }))
}

class Stage {
  readonly canvas = document.createElement('canvas')
  private readonly renderer: THREE.WebGLRenderer
  private readonly camera = new THREE.PerspectiveCamera(30, 1.25, 0.1, 60)
  private readonly back = new THREE.Scene()
  private readonly main = new THREE.Scene()
  private readonly glass = new THREE.Scene()
  private readonly front = new THREE.Scene()
  private readonly ink: InkPipeline
  private readonly fx: FxStage
  private readonly onScreen: () => boolean
  private readonly machine = new THREE.Group()
  private readonly shell = new THREE.Group()
  private readonly knob = new THREE.Group()
  private readonly toned: THREE.ShaderMaterial[] = []
  private readonly pile: Array<{ capsule: SplitCapsule; home: THREE.Vector3; spin: number }> = []
  private readonly hero = makeSplitCapsule(0.5, 1)
  private readonly prize = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }))
  private readonly chute = new THREE.Vector3(0.72, -1.7, 1.1)
  private readonly tray = new THREE.Vector3(0.72, -2.02, 1.8)
  private readonly centre = onAxis(2.4)
  private readonly sizes = new ResizeObserver(() => this.resize())
  private host: HTMLElement | null = null
  private raf = 0
  private last = 0
  private clock = -1
  private tier: CapsuleTier = 1
  private burst = false
  private lid = 0
  private lidSpeed = 0
  private pop = 0
  private popSpeed = 0
  private prizeLoad = 0
  private prizeReady = false
  private opened: (() => void) | null = null
  private deadline: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.canvas.style.cssText = 'display:block;width:100%;height:100%'
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: true, powerPreference: 'high-performance' })
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.autoClear = false
    const touch = matchMedia('(pointer: coarse)').matches
    // Phones get a smaller ink buffer; the outline stays clean and the frame time halves.
    this.ink = new InkPipeline(this.renderer, touch ? { ss: 1.3, maxDimPx: 1100 } : { ss: 1.6, maxDimPx: 1680 })
    this.fx = new FxStage(this.back, this.front)
    this.camera.position.copy(EYE)
    this.camera.lookAt(AIM)
    this.build()
    this.pose()
    this.onScreen = watchCanvasActive(this.canvas, () => this.resume())
    // Without preventDefault the browser never hands a lost context back.
    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault()
      if (this.raf) cancelAnimationFrame(this.raf)
      this.raf = 0
    })
    this.canvas.addEventListener('webglcontextrestored', () => this.resume())
  }

  private build(): void {
    const tone = tones('#8f86c9')
    const body = roundedBox(2.8, 1.8, 1.9, 0.34, tone.color, tone)
    body.position.y = -1.55
    const cap = solid(new THREE.CylinderGeometry(0.3, 0.46, 0.2, 40), tone)
    cap.position.y = DOME.y + DOME_R - 0.04
    const handle = roundedBox(0.74, 0.2, 0.16, 0.08, tone.color, tone)
    handle.position.z = 0.12
    this.toned.push(body.material, cap.material, handle.material)

    const collar = solid(new THREE.CylinderGeometry(1.2, 1.3, 0.24, 56), CREAM)
    collar.position.y = -0.55
    const plate = solid(new THREE.CylinderGeometry(0.46, 0.46, 0.14, 44), CREAM)
    plate.rotation.x = Math.PI / 2
    this.knob.add(plate, handle)
    this.knob.position.set(-0.62, -1.5, 0.99)
    const slot = roundedBox(0.86, 0.6, 0.12, 0.16, '#57428f', { shade: '#3f2d70', deepShade: '#2c1d55' })
    slot.position.set(0.72, -1.74, 0.93)
    this.machine.add(body, cap, collar, this.knob, slot)

    for (const [x, y, z, tier] of PILE) {
      const capsule = makeSplitCapsule(0.3, 0.72)
      styleSplitCapsule(capsule, tier)
      const home = new THREE.Vector3(x, y, z).add(DOME)
      const spin = x * 5 + z * 3
      capsule.g.rotation.set(z * 2, x * 2, spin)
      this.machine.add(capsule.g)
      this.pile.push({ capsule, home, spin })
    }
    this.main.add(this.machine, this.hero.g)
    this.back.add(makeHoverShadow(4.6, 1.8, -2.46))

    // The ink pass has no translucent materials, so the glass is drawn after it
    // against the depth that pass leaves behind.
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(DOME_R, 48, 32),
      new THREE.MeshBasicMaterial({ color: '#e9e2ff', transparent: true, opacity: 0.16, depthWrite: false }),
    )
    dome.position.copy(DOME)
    const rim = new THREE.Mesh(new THREE.RingGeometry(DOME_R - 0.035, DOME_R + 0.02, 96), new THREE.MeshBasicMaterial({ color: INK }))
    rim.position.copy(DOME)
    rim.lookAt(EYE)
    const shine = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false })
    const gloss = new THREE.Group()
    gloss.add(
      new THREE.Mesh(new THREE.RingGeometry(DOME_R * 0.74, DOME_R * 0.82, 32, 1, 0.55, 0.7), shine),
      new THREE.Mesh(new THREE.RingGeometry(DOME_R * 0.74, DOME_R * 0.82, 8, 1, 1.4, 0.16), shine),
    )
    const toEye = EYE.clone().sub(DOME)
    const reach = toEye.length()
    // Sits on the near side of the glass and shrinks to keep its place on screen.
    gloss.position.copy(DOME).addScaledVector(toEye.normalize(), 1.25)
    gloss.scale.setScalar((reach - 1.25) / reach)
    gloss.lookAt(EYE)
    this.shell.add(dome, rim, gloss)
    this.glass.add(this.shell, this.prize)
  }

  get lost(): boolean {
    return this.renderer.getContext().isContextLost()
  }

  dispose(): void {
    this.detach()
    this.renderer.dispose()
  }

  attach(host: HTMLElement, tone: string): void {
    this.detach()
    this.host = host
    host.appendChild(this.canvas)
    this.sizes.observe(host)
    this.setTone(tone)
    this.resize()
  }

  detach(): void {
    this.reset()
    this.sizes.disconnect()
    this.canvas.remove()
    this.host = null
  }

  setTone(color: string): void {
    const look = tones(color)
    for (const material of this.toned) {
      material.uniforms.color!.value.set(look.color)
      material.uniforms.shade!.value.set(look.shade)
      material.uniforms.deepShade!.value.set(look.deepShade)
    }
    this.draw()
  }

  play(tier: CapsuleTier, portrait: string | null): Promise<void> {
    this.reset()
    this.tier = tier
    styleSplitCapsule(this.hero, tier)
    this.loadPrize(portrait)
    this.clock = 0
    this.last = performance.now()
    return new Promise((resolve) => {
      this.opened = resolve
      this.deadline = setTimeout(() => this.announce(), DEADLINE_MS)
      this.raf = requestAnimationFrame(this.frame)
    })
  }

  reset(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.clock = -1
    this.burst = false
    this.lid = this.lidSpeed = this.pop = this.popSpeed = 0
    this.prizeLoad += 1
    this.prizeReady = false
    // A long step ages every particle and flash out.
    this.fx.step(10)
    this.announce()
    this.pose()
    this.draw()
  }

  private announce(): void {
    if (this.deadline) clearTimeout(this.deadline)
    this.deadline = null
    const opened = this.opened
    this.opened = null
    opened?.()
  }

  private loadPrize(url: string | null): void {
    if (!url) return
    const load = this.prizeLoad
    new THREE.TextureLoader().load(url, (texture) => {
      if (load !== this.prizeLoad) return texture.dispose()
      texture.colorSpace = THREE.SRGBColorSpace
      const material = this.prize.material
      material.map?.dispose()
      material.map = texture
      material.needsUpdate = true
      const image = texture.image as { width: number; height: number }
      const wide = image.width / Math.max(1, image.height)
      this.prize.userData.size = wide >= 1 ? [1.9, 1.9 / wide] : [1.9 * wide, 1.9]
      this.prizeReady = true
    })
  }

  private resume(): void {
    if (this.lost) return
    if (this.clock < 0) return this.draw()
    if (this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  private readonly frame = (now: number): void => {
    this.raf = 0
    // Off screen or in a hidden tab nothing is drawn; resume() picks the clock back up.
    if (!this.onScreen()) return
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    this.clock += dt
    holoTime.value += dt
    if (this.clock >= OPEN && !this.burst) this.crack()
    if (this.burst) {
      this.lidSpeed = (this.lidSpeed + (1 - this.lid) * 120 * dt) * Math.exp(-11 * dt)
      this.lid += this.lidSpeed * dt
      this.popSpeed = (this.popSpeed + (1 - this.pop) * 150 * dt) * Math.exp(-10 * dt)
      this.pop += this.popSpeed * dt
    }
    this.fx.step(dt)
    this.pose()
    this.draw()
    if (this.clock >= SHOWN) this.announce()
    const settled = this.clock > SHOWN + 0.6 && this.fx.active.size === 0 && this.fx.systems.every((system) => system.ps.length === 0)
    if (!settled) this.raf = requestAnimationFrame(this.frame)
  }

  private crack(): void {
    this.burst = true
    const look = TIERS[this.tier]
    const holo = this.tier === 5
    const { x, y } = onAxis(0.6)
    this.fx.spawnBurst({ x, y, z: 0.6, color: look.main, core: look.core, holo, maxScale: 1.9 })
    this.fx.spawnWave({ x, y, z: 0.6, color: look.main, core: look.core, holo, maxScale: 2.0 })
    this.fx.burst(this.fx.confetti, 36 + this.tier * 10, { origin: [x, y, 0.6], speed: 5.2, colors: look.fx, up: 1.4, g: -9, life: 1.1 })
    this.fx.burst(this.fx.kira, 12 + this.tier * 4, { origin: [x, y, 0.6], speed: 3.4, colors: look.fx, life: 0.8 })
    this.fx.burst(this.fx.smoke, 10, { origin: [x, y, 0.6], speed: 2.4, colors: look.smoke, life: 0.7 })
  }

  /** Every transform is a function of the clock, so a paused frame resumes in place. */
  private pose(): void {
    const t = Math.max(0, this.clock)
    const rattle = t > 0 && t < 1 ? Math.sin(Math.PI * t) : 0
    this.knob.rotation.z = -Math.PI * 2 * ease(clamp01(t / 0.75))
    this.machine.rotation.z = this.shell.rotation.z = Math.sin(t * 42) * 0.012 * rattle
    this.pile.forEach(({ capsule, home, spin }, index) => {
      capsule.g.position.set(
        home.x + Math.sin(t * 31 + index * 1.7) * 0.05 * rattle,
        home.y + Math.abs(Math.sin(t * 23 + index)) * 0.14 * rattle,
        home.z,
      )
      capsule.g.rotation.z = spin + Math.sin(t * 19 + index) * 0.3 * rattle
    })

    const hero = this.hero
    hero.g.visible = this.clock >= DROP
    let scale = 0.55
    hero.g.rotation.set(0.22, 0, 0)
    if (t < RISE) {
      hero.g.position.lerpVectors(this.chute, this.tray, backOut(clamp01((t - DROP) / (RISE - DROP))))
    } else if (t < SHAKE) {
      const along = ease((t - RISE) / (SHAKE - RISE))
      hero.g.position.lerpVectors(this.tray, this.centre, along)
      hero.g.position.y += Math.sin(Math.PI * along) * 0.6
      hero.g.rotation.z = -Math.PI * 2 * along
      scale = 0.55 + 0.8 * along
    } else {
      hero.g.position.copy(this.centre)
      scale = 1.35
      if (t < OPEN) {
        const build = (t - SHAKE) / (OPEN - SHAKE)
        const beat = Math.sin((t - SHAKE) * 40)
        hero.g.rotation.z = beat * 0.12 * build
        scale *= 1 + Math.abs(beat) * 0.05 * build
      }
    }
    hero.g.scale.setScalar(scale)
    const lid = this.lid
    hero.topPivot.position.set(lid * 0.95, lid * 0.7, -lid * 0.2)
    hero.topPivot.rotation.set(-lid * 0.25, 0, -lid * 1.15)
    hero.botPivot.position.set(0, -lid * 0.3, 0)
    // Shut, both halves share one part id so the seam is the only inner line.
    hero.botMat.uniforms.partId!.value = lid < 0.03 ? hero.pidTop : hero.pidBot

    const [width, height] = (this.prize.userData.size as [number, number] | undefined) ?? [1.9, 1.9]
    this.prize.visible = this.prizeReady && this.pop > 0.01
    this.prize.position.copy(this.centre)
    this.prize.position.y += 0.38 * this.pop
    // Just behind the capsule's middle, so the near wall of the lower half covers its foot.
    this.prize.position.z -= 0.06
    this.prize.scale.set(width * this.pop, height * this.pop, 1)
  }

  private resize(): void {
    const width = this.host?.clientWidth ?? 0
    const height = this.host?.clientHeight ?? 0
    if (!width || !height) return
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height, false)
    this.ink.resize(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.draw()
  }

  private draw(): void {
    if (!this.host) return
    const renderer = this.renderer
    renderer.setRenderTarget(null)
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, true, false)
    renderer.render(this.back, this.camera)
    this.ink.render(this.main, this.camera)
    renderer.render(this.glass, this.camera)
    renderer.render(this.front, this.camera)
  }
}

// One canvas for the whole session: the engine's visibility watcher keeps its
// listeners for good, so a stage per visit would pile them up along with GL contexts.
let stage: Stage | null = null

/** `onLost` fires when a draw is asked for while the GL context is gone; the caller should stop using the stage. */
export function mountStage(host: HTMLElement, tone: string, onLost: () => void): StageHandle {
  // A context that was taken away and not handed back leaves a dead canvas; start over.
  if (stage?.lost) {
    stage.dispose()
    stage = null
  }
  const mine = (stage ??= new Stage())
  mine.attach(host, tone)
  const held = (): boolean => mine.canvas.parentElement === host
  return {
    play: (tier, portrait) => {
      if (!held()) return Promise.resolve()
      if (mine.lost) {
        onLost()
        return Promise.resolve()
      }
      return mine.play(tier, portrait)
    },
    reset: () => { if (held()) mine.reset() },
    setTone: (color) => { if (held()) mine.setTone(color) },
    release: () => { if (held()) mine.detach() },
  }
}
