type Props = Record<string, unknown>
export interface Drawn {
  tag: string
  props: Props
  children: Child[]
}
export type Child = Drawn | string
type Loose = Child | null | undefined | false | Loose[]

/** What to draw. Plain objects, so that tests read them without a page. */
export const h = (tag: string, props: Props = {}, ...children: Loose[]): Drawn => ({
  tag,
  props,
  children: (children.flat(Infinity as 1) as Loose[]).filter((child): child is Child => !!child)
})

const SVG = 'http://www.w3.org/2000/svg'
const drawn = new WeakMap<Node, Props>()

const isSame = (node: Node, child: Child) =>
  typeof child === 'string'
    ? node instanceof Text
    : node instanceof Element && node.localName === child.tag && drawn.get(node)?.key === child.props.key

function create(child: Child): Node {
  if (typeof child === 'string') return document.createTextNode(child)
  const inSvg = child.tag === 'svg' || child.tag === 'path'
  return inSvg ? document.createElementNS(SVG, child.tag) : document.createElement(child.tag)
}

function setProps(node: Element, props: Props): void {
  const target = node as unknown as Record<string, unknown>
  for (const name of new Set([...Object.keys(drawn.get(node) ?? {}), ...Object.keys(props)])) {
    const value = props[name]
    if (name === 'key') continue
    if (name.startsWith('on')) target[name] = value ?? null
    else if (name === 'style') (node as HTMLElement).style.cssText = String(value ?? '')
    else if (name === 'value' || name === 'checked') {
      if (target[name] !== value) target[name] = value
    } else if (value === undefined || value === null || (value === false && !name.startsWith('aria-'))) node.removeAttribute(name)
    else node.setAttribute(name, value === true && !name.startsWith('aria-') ? '' : String(value))
  }
  drawn.set(node, props)
}

/** Changes only what differs: a field keeps its focus while it is typed in. */
export function patch(parent: Node, children: Child[]): void {
  children.forEach((child, n) => {
    const node = Array.from(parent.childNodes).slice(n).find((other) => isSame(other, child)) ?? create(child)
    if (node !== parent.childNodes[n]) parent.insertBefore(node, parent.childNodes[n] ?? null)
    if (typeof child === 'string') {
      if (node.nodeValue !== child) node.nodeValue = child
      return
    }
    // A select takes its value only once it has its options.
    patch(node, child.children)
    setProps(node as Element, child.props)
  })
  while (parent.childNodes.length > children.length) parent.lastChild!.remove()
}
