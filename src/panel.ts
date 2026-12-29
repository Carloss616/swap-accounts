import { connect, draw } from './app'
import { patch } from './dom'

const app = document.getElementById('app')!
document.documentElement.lang = orca.locale
connect((focus) => {
  patch(app, draw())
  if (!focus) return
  const target = focus.map((id) => document.getElementById(id)).find((found) => found)
  if (target?.id === 'back') scrollTo(0, 0)
  target?.focus()
})
