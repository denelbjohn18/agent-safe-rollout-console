import React, { useEffect, useRef } from 'react'
import './agent-mascot.css'

export const AGENT_LOADING_DURATION = 3400

function smooth(start, end, time) {
  const progress = Math.max(0, Math.min(1, (time - start) / (end - start)))
  return progress * progress * (3 - 2 * progress)
}

function blend(from, to, progress) {
  return from + (to - from) * progress
}

function placeCircle(circle, x, y, size) {
  circle.style.width = circle.style.height = `${size}px`
  circle.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`
}

function drawMascot(mascot, time) {
  const [leftDot, rightDot, face, leftEye, rightEye] = mascot.children
  const morph = smooth(390, 770, time) * (1 - smooth(1510, 1860, time))
  const returnGlance = smooth(1660, 2080, time) * (1 - smooth(2110, 2399, time))
  const lookUp = smooth(2400, 2570, time) * (1 - smooth(2800, 2970, time))
  const lookDown = smooth(2950, 3080, time) * (1 - smooth(3140, 3350, time))
  const tilt = blend(19, -22, returnGlance) - 11 * lookUp + 7 * lookDown
  const wave = (index) => (1 + Math.sin((time - 765) * 2 * Math.PI / 635 - index * 1.55)) / 2
  const dotSize = (index) => 4.5 + 2.8 * wave(index)
  const eyeOpacity = 1 - smooth(.08, .56, morph)
  const drift = Math.sin(time / 380) * .25 * (1 - morph) * (1 - smooth(2400, 2680, time))

  // The face becomes the center dot while the two side dots move apart.
  const faceSize = blend(26, dotSize(1) + .4, morph)
  placeCircle(face, 0, drift, faceSize)
  const yellow = Math.round(smooth(.12, .80, morph) * 100)
  face.style.background = `color-mix(in srgb, var(--yellow) ${yellow}%, #0f0f0f)`
  face.style.boxShadow = `inset 0 0 0 1px color-mix(in srgb, var(--line-strong) ${100 - yellow}%, transparent)`

  for (const [index, dot] of [leftDot, rightDot].entries()) {
    const phase = index * 2
    const x = (index === 0 ? -10 : 10) * morph
    const y = (1 - wave(phase)) * .9 * morph
    placeCircle(dot, x, y, blend(faceSize * .45, dotSize(phase), morph))
    dot.style.opacity = smooth(.06, .72, morph) * (.53 + .47 * wave(phase))
  }

  for (const [index, eye] of [leftEye, rightEye].entries()) {
    const x = (index === 0 ? -3.65 : 3.65) + 4.6 * returnGlance
    const y = (index === 0 ? -.85 : .95) - 4.45 * returnGlance + drift - 3.9 * lookUp + 2.8 * lookDown
    eye.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) rotate(${tilt}deg) scaleY(${blend(1, .65, morph)})`
    eye.style.opacity = eyeOpacity
  }
}

export default function AgentMascot() {
  const mascotRef = useRef(null)

  useEffect(() => {
    const mascot = mascotRef.current
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const startTime = performance.now()
    let frame

    function renderFrame(now) {
      const time = Math.min(AGENT_LOADING_DURATION, Math.max(0, now - startTime))
      drawMascot(mascot, time)
      if (time < AGENT_LOADING_DURATION) frame = requestAnimationFrame(renderFrame)
    }

    function updateMotion() {
      cancelAnimationFrame(frame)
      if (reducedMotion.matches) drawMascot(mascot, 0)
      else renderFrame(performance.now())
    }

    updateMotion()
    reducedMotion.addEventListener('change', updateMotion)
    return () => {
      cancelAnimationFrame(frame)
      reducedMotion.removeEventListener('change', updateMotion)
    }
  }, [])

  return <span className="agent-mascot" aria-hidden="true" ref={mascotRef}>
    <span className="agent-mascot-dot" />
    <span className="agent-mascot-dot" />
    <span className="agent-mascot-face" />
    <span className="agent-mascot-eye agent-mascot-eye-left" />
    <span className="agent-mascot-eye agent-mascot-eye-right" />
  </span>
}
