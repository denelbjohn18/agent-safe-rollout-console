import React from 'react'
import logo from './approved-pause.png'

export default function Brand({ className }) {
  return <div className={className}>
    <span className="brand-mark"><img src={logo} alt="" width="128" height="128" /></span>
    <span>Agent-Safe Rollout Console</span>
  </div>
}
