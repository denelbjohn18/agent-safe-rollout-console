import React from 'react'
import logo from './approved-pause.png'

export default function Brand({ className, onHome }) {
  return <a className={`brand-link ${className}`} href="/" onClick={(event) => {
    if (!onHome || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onHome()
  }}>
    <span className="brand-mark"><img src={logo} alt="" width="128" height="128" /></span>
    <span>Agent-Safe Rollout Console</span>
  </a>
}
