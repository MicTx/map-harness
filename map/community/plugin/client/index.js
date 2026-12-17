/** Native DSH conversation card. All drawing inputs come from the recorded tool result. */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-map',
  factory(require) {
    const { createElement: h, useEffect, useMemo, useRef, useState } = require('react')
    const NS = 'communityMap'
    const en = {
      map: 'Map', search: 'Place search', loading: 'Working…', empty: 'No matching places',
      failed: 'Map unavailable. Check the request and try again.',
      unavailable: 'This saved map cannot be displayed.', inspect: 'Inspect',
      in: 'Zoom in', out: 'Zoom out', fit: 'Fit all', layers: 'Layers',
      navigate: 'Drag or use the arrow keys to pan. Use + and − to zoom, Home to fit all.',
      hidden: 'All layers are hidden', labels: 'Labels',
      length: 'Length', area: 'Area', wgs: 'WGS 84', tianditu: 'Tianditu · CGCS2000',
      notConfigured: 'Configure Tianditu on the host or search local points.',
      offline: 'Tianditu unavailable. Retry or search local points.',
    }
    const zh = {
      map: '地图', search: '地点搜索', loading: '处理中…', empty: '没有匹配的地点',
      failed: '无法显示地图，请检查请求后重试',
      unavailable: '无法显示这份已保存的地图', inspect: '查看详情',
      in: '放大', out: '缩小', fit: '全图', layers: '图层',
      navigate: '拖动或用方向键平移，按 + 和 − 缩放，按 Home 显示全图',
      hidden: '已隐藏所有图层', labels: '标注',
      length: '长度', area: '面积', wgs: 'WGS 84', tianditu: '天地图 · CGCS2000',
      notConfigured: '请在主机配置天地图密钥，或搜索本地点位',
      offline: '天地图暂不可用，请重试或搜索本地点位',
    }
    const colors = ['#078681', '#5069e8', '#cf6921', '#a354c5', '#c74569', '#65842e', '#377ba2', '#967141']
    const start = { zoom: 1, x: 0, y: 0 }
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
    const label = value => typeof value === 'string' && value.length <= 128 && value.trim() !== ''
      && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
    const metric = value => value === undefined || (Number.isFinite(value) && value >= 0)

    // A replay can contain data from a different version or an edited recording.
    function readLayers(meta) {
      if (meta?.kind !== 'dsh-plugin-map/v1' || !Array.isArray(meta.layers) || meta.layers.length > colors.length) return
      const names = new Set()
      let count = 0
      let vertices = 0
      function point(p) {
        return ++vertices <= 2000 && Array.isArray(p) && p.length === 2
          && Number.isFinite(p[0]) && Math.abs(p[0]) <= 180 && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90
      }
      for (const layer of meta.layers) {
        if (!label(layer?.name) || !Array.isArray(layer.features) || layer.features.length === 0
            || !metric(layer.lengthKm) || !metric(layer.areaKm2)) return
        if (names.has(layer.name)) return
        names.add(layer.name)
        count += layer.features.length
        if (count > 200) return
        for (const feature of layer.features) {
          if (feature?.type !== 'Feature' || !label(feature.properties?.name)) return
          const c = feature.geometry?.coordinates
          if (!Array.isArray(c)) return
          switch (feature.geometry.type) {
            case 'Point': if (!point(c)) return
              break
            case 'LineString': if (c.length < 2 || !c.every(point)) return
              break
            case 'Polygon':
              if (!c.length || !c.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.every(point)
                && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1])) return
              break
            default: return
          }
        }
      }
      return meta.layers
    }

    function paths({ type, coordinates }) {
      if (type === 'Point') return [[coordinates]]
      if (type === 'LineString') return [coordinates]
      return coordinates
    }

    // Unwrap each edge to its short arc, then align other paths and stops with the widest path.
    function unwrap(path) {
      let previous = path[0][0]
      const values = path.map(([x]) => {
        previous = x + 360 * Math.round((previous - x) / 360)
        return previous
      })
      const min = Math.min(...values)
      const max = Math.max(...values)
      return { path, values, span: max - min, center: (max + min) / 2 }
    }

    function extent(layers) {
      const lines = layers.flatMap(layer => layer.features.flatMap(f => paths(f.geometry))).map(unwrap)
      const points = lines.flatMap(line => line.path)
      const xs = points.map(p => p[0]).sort((a, b) => a - b)
      const ys = points.map(p => p[1])
      let gap = xs[0] + 360 - xs.at(-1)
      let west = xs[0]
      for (let i = 1; i < xs.length; i++) {
        const delta = xs[i] - xs[i - 1]
        if (delta > gap) {
          gap = delta
          west = xs[i]
        }
      }
      const south = Math.min(...ys)
      const north = Math.max(...ys)
      const lat = (south + north) / 2
      const widest = lines.reduce((a, b) => a.span >= b.span ? a : b)
      const center = widest.span > 0 ? widest.center : west + (360 - gap) / 2
      const longitudes = new Map()
      for (const line of lines) {
        const shift = 360 * Math.round((center - line.center) / 360)
        line.path.forEach((point, i) => longitudes.set(point, line.values[i] + shift))
      }
      const left = Math.min(...longitudes.values())
      const right = Math.max(...longitudes.values())
      return {
        longitudes, span: right - left, lon: (left + right) / 2, lat, height: north - south,
        cos: Math.max(0.01, Math.cos(lat * Math.PI / 180)),
      }
    }

    function ticks(center, pixels, size, limit) {
      const target = 75 / pixels
      const unit = 10 ** Math.floor(Math.log10(target))
      const step = [1, 2, 5, 10].find(n => n * unit >= target) * unit
      const first = Math.ceil((center - size / 2 / pixels) / step)
      const marks = []
      for (let i = first; i < first + Math.ceil(size / 75) + 1; i++) {
        let value = i * step
        const position = (value - center) * pixels
        if (Math.abs(position) >= size / 2 - 12) continue
        if (limit && Math.abs(value) > 90) continue
        if (!limit) value -= 360 * Math.floor((value + 180) / 360)
        const decimals = Math.max(0, -Math.floor(Math.log10(step)))
        marks.push({ position, label: value.toFixed(decimals) + '°' })
      }
      return marks
    }

    function anchor(type, path) {
      if (type === 'Point') return path[0]
      if (type === 'LineString') {
        const i = Math.floor(path.length / 2)
        if (path.length % 2 === 1) return path[i]
        return [(path[i - 1][0] + path[i][0]) / 2, (path[i - 1][1] + path[i][1]) / 2]
      }
      const x = path.map(p => p[0])
      const y = path.map(p => p[1])
      return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2]
    }

    function drawing(bounds, layers, hidden, labels, width, height, view) {
      const scale = Math.min(
        (width - 80) / Math.max(bounds.span * bounds.cos, 0.01),
        (height - 74) / Math.max(bounds.height, 0.01),
      ) * view.zoom
      const dx = scale * bounds.cos
      const lon = bounds.lon + view.x / dx
      const lat = bounds.lat - view.y / scale
      function project(point) {
        const x = bounds.longitudes.get(point)
        const y = point[1]
        return [width / 2 + (x - lon) * dx, height / 2 + (lat - y) * scale]
      }
      const nodes = []
      for (const { position, label } of ticks(lon, dx, width, false)) {
        const x = width / 2 + position
        nodes.push(h('g', { key: 'x' + x },
          h('line', { x1: x, x2: x, y2: height }),
          h('text', { x, y: height - 7, textAnchor: 'middle' }, label)))
      }
      for (const { position, label } of ticks(lat, scale, height, true)) {
        const y = height / 2 - position
        nodes.push(h('g', { key: 'y' + y },
          h('line', { y1: y, y2: y, x2: width }),
          h('text', { x: 7, y: y - 4 }, label)))
      }
      const occupied = []
      const names = []
      const dots = []
      layers.forEach((layer, i) => {
        if (hidden.includes(i)) return
        const color = colors[i]
        layer.features.forEach(({ geometry, properties }, j) => {
          const key = i + '/' + j
          const title = h('title', null, properties.name)
          const projected = paths(geometry).map(path => path.map(project))
          const [x, y] = anchor(geometry.type, projected[0])
          if (geometry.type === 'Point') {
            dots.push(h('circle', { key, cx: x, cy: y, r: 5, fill: color }, title))
          } else {
            const area = geometry.type === 'Polygon'
            const d = projected.map(path => 'M' + path.join('L') + (area ? 'Z' : '')).join('')
            nodes.push(h('path', { key, d, stroke: color, fill: area ? color : 'none', fillRule: 'evenodd' }, title))
          }
          if (!labels || !properties.name || y < 28 || y >= height || x < 0 || x > width) return
          const chars = Array.from(properties.name)
          const max = Math.min(20, Math.floor((width - 24) / 13))
          let text = properties.name
          if (chars.length > max) text = chars.slice(0, max - 1).join('') + '…'
          const radius = text.length * 6.5
          const cx = clamp(x, radius + 4, width - radius - 4)
          if (occupied.some(p => Math.abs(p.x - cx) < p.radius + radius + 4 && Math.abs(p.y - y) < 18)) return
          occupied.push({ x: cx, y, radius })
          names.push(h('text', { key: 'label' + key, x: cx, y: y - 11, textAnchor: 'middle', className: 'dpm-name' }, text))
        })
      })
      return [...nodes, ...dots, ...names]
    }

    function MapPanel({ layers, t, title, source, inspect }) {
      const bounds = useMemo(() => extent(layers), [layers])
      const [view, setView] = useState(start)
      const [hidden, setHidden] = useState([])
      const [labels, setLabels] = useState(true)
      const [size, setSize] = useState({ width: 480, height: 240 })
      const svg = useRef(null)
      const drag = useRef(null)
      // Geographic projection and collision checks need the CSS-sized map in pixels.
      useEffect(() => {
        const observer = new ResizeObserver(([entry]) => {
          const { width, height } = entry.contentRect
          if (width > 100 && height > 100) setSize({ width, height })
        })
        observer.observe(svg.current)
        return () => observer.disconnect()
      }, [])
      function zoom(factor) {
        setView(v => {
          const next = clamp(v.zoom * factor, 1, 64)
          return { zoom: next, x: v.x * next / v.zoom, y: v.y * next / v.zoom }
        })
      }
      function pan(x, y) {
        setView(v => ({
          zoom: v.zoom,
          x: clamp(v.x + x, -size.width * v.zoom / 2, size.width * v.zoom / 2),
          y: clamp(v.y + y, -size.height * v.zoom / 2, size.height * v.zoom / 2),
        }))
      }
      function onKeyDown(event) {
        if (event.ctrlKey || event.altKey || event.metaKey) return
        switch (event.key) {
          case '+': case '=': zoom(2); break
          case '-': zoom(0.5); break
          case 'ArrowRight': pan(36, 0); break
          case 'ArrowLeft': pan(-36, 0); break
          case 'ArrowUp': pan(0, -36); break
          case 'ArrowDown': pan(0, 36); break
          case 'Home': setView(start); break
          default: return
        }
        event.preventDefault()
        event.stopPropagation()
      }
      function onPointerDown(event) {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }
      function onPointerMove(event) {
        const last = drag.current
        if (last?.id !== event.pointerId) return
        pan(last.x - event.clientX, last.y - event.clientY)
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }
      function stop(event) {
        if (drag.current?.id === event.pointerId) drag.current = null
      }
      function toggle(index) {
        setHidden(prev => prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index])
      }
      const { width, height } = size
      return h('section', { className: 'dpm-map', 'aria-label': title },
        h('div', { className: 'dpm-bar' },
          h('strong', null, title),
          h('div', { className: 'dpm-tools' },
            h('button', { type: 'button', 'aria-label': t('out'), disabled: view.zoom === 1, onClick: () => zoom(0.5) }, '−'),
            h('span', { 'aria-live': 'polite' }, view.zoom + '×'),
            h('button', { type: 'button', 'aria-label': t('in'), disabled: view.zoom === 64, onClick: () => zoom(2) }, '+'),
            h('button', { type: 'button', onClick: () => setView(start) }, t('fit')))),
        h('svg', {
          ref: svg, role: 'img', tabIndex: 0, 'aria-label': title + ' · ' + t('navigate'),
          viewBox: [0, 0, width, height].join(' '),
          onPointerDown, onPointerMove, onPointerUp: stop, onLostPointerCapture: stop, onPointerCancel: stop, onKeyDown,
        },
        drawing(bounds, layers, hidden, labels, width, height, view),
        hidden.length === layers.length && h('text', {
          x: width / 2, y: height / 2, textAnchor: 'middle', className: 'dpm-name',
        }, t('hidden'))),
        h('div', { className: 'dpm-layers', role: 'group', 'aria-label': t('layers') },
          layers.map((layer, i) => h('button', {
            type: 'button', key: layer.name, 'aria-pressed': !hidden.includes(i), onClick: () => toggle(i),
          },
          h('span', { className: 'dpm-dot', style: { '--dpm-color': colors[i] } }),
          h('span', { className: 'dpm-label' }, layer.name),
          h('span', { className: 'dpm-count' }, layer.features.length),
          layer.lengthKm !== undefined && h('span', null, t('length') + ' ' + layer.lengthKm + ' km'),
          layer.areaKm2 !== undefined && h('span', null, t('area') + ' ' + layer.areaKm2 + ' km²')))),
        h('div', { className: 'dpm-foot' },
          h('label', null, h('input', {
            type: 'checkbox', checked: labels, onChange: () => setLabels(v => !v),
          }), t('labels')),
          h('span', null, t(source === 'tianditu' ? 'tianditu' : 'wgs')),
          inspect && h('button', { type: 'button', onClick: inspect }, t('inspect'))))
    }

    function MapCard({ phase, block, callId, toolName, t, inspect }) {
      const title = t(toolName === 'map_search' ? 'search' : 'map')
      const layers = useMemo(() => readLayers(block.meta), [block.meta])
      let message
      if (phase !== 'result') message = t('loading')
      else if (block.isError) {
        const reason = block.content?.find(item => item.type === 'text')?.text
        if (reason?.includes('SEARCH_NOT_CONFIGURED')) message = t('notConfigured')
        else if (reason?.includes('SEARCH_UNAVAILABLE')) message = t('offline')
        else message = t('failed')
      }
      else if (!layers) message = t('unavailable')
      else if (layers.length === 0) message = t('empty')
      else return h(MapPanel, { key: callId, layers, title, t, inspect, source: block.meta.source })
      return h('div', { className: 'dpm-status', role: 'status' }, title, ' · ', message,
        phase === 'result' && inspect && h('button', { type: 'button', onClick: inspect }, t('inspect')))
    }

    // DSH collapses tool rows on completion. Keep the last successful map visible below the reply.
    const turnMap = {
      kind: 'communityMap',
      match: {
        'turn/start': event => ({ id: String(event.data.turn), role: 'start' }),
        'tool/call': event => ['map_view', 'map_search'].includes(event.data.name)
          ? { id: String(event.data.turn), role: 'update' } : null,
        'tool/result': event => event.surfaceOp === 'append' && event.data.meta?.kind === 'dsh-plugin-map/v1'
          ? { id: String(event.data.turn), role: 'update' } : null,
      },
      start: (_context, { event }) => ({ turn: event.data.turn, calls: new Map() }),
      update({ state }, { event }) {
        const data = event.data
        if (event.type === 'tool/call') {
          const calls = new Map(state.calls)
          calls.set(data.callId, { step: data.step, name: data.name })
          return { ...state, calls }
        }
        const callId = data.message.source.callId
        const call = state.calls.get(callId)
        if (!call || call.step !== data.step || data.message.isError) return state
        const layers = readLayers(data.meta)
        if (!layers?.length) return state
        const calls = new Map(state.calls)
        calls.delete(callId)
        return { ...state, calls, last: { callId, layers, source: data.meta.source, name: call.name } }
      },
      buildLocationData({ state }, scope, previous) {
        if (scope !== 'turn' || !state?.last) return null
        if (previous?.value === state.last) return previous
        return { kind: 'turn', key: 'communityMap', turn: state.turn, value: state.last }
      },
    }

    function TurnMap({ turn, t }) {
      const last = turn.data.get('communityMap')
      if (!last) return null
      return h(MapPanel, {
        key: last.callId, layers: last.layers, source: last.source, t,
        title: t(last.name === 'map_search' ? 'search' : 'map'),
      })
    }

    const stylesheet = `
.dpm-map,.dpm-status {
  --dpm-line:var(--dsw-alias-border-l2,#d8dedf);
  --dpm-soft:var(--dsw-alias-label-secondary,#516265);
  --dpm-ink:var(--dsw-alias-label-primary,#203237);
  --dpm-bg:var(--dsw-alias-bg-layer-1,#fff);
  font:var(--dsw-font-xs-13,13px/1.45 system-ui,sans-serif);
  color:var(--dpm-ink);
  overflow-wrap:anywhere;
}
.dpm-map {border:1px solid var(--dpm-line);border-radius:12px;overflow:hidden;background:var(--dpm-bg);min-width:0;width:100%;box-sizing:border-box}
.dpm-map button,.dpm-status button {border:0;background:transparent;color:inherit;cursor:pointer;font:inherit;padding:4px 8px;min-height:30px;min-width:30px;border-radius:6px;overflow-wrap:anywhere}
.dpm-map button:disabled {opacity:.42;cursor:default}
.dpm-map button:focus-visible,.dpm-status button:focus-visible,.dpm-map svg:focus-visible {outline:2px solid var(--dsw-alias-state-business-primary,#2865cf);outline-offset:-2px}
@media (hover:hover) {
  .dpm-map button:enabled:hover,.dpm-status button:hover {background:var(--dsw-alias-interactive-bg-hover,#7685821c)}
}
.dpm-bar,.dpm-tools,.dpm-layers,.dpm-foot,.dpm-foot label {display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.dpm-bar,.dpm-foot {padding:6px 12px}
.dpm-bar {justify-content:space-between}
.dpm-bar strong {font-weight:500}
.dpm-tools {gap:2px;font-variant-numeric:tabular-nums}
.dpm-tools span {min-width:28px;text-align:center}
.dpm-map svg {width:100%;aspect-ratio:2;min-height:208px;max-height:300px;display:block;background:color-mix(in srgb,#168c81 7%,var(--dpm-bg));outline-offset:-2px;cursor:grab;touch-action:none;user-select:none}
.dpm-map svg:active {cursor:grabbing}
.dpm-map line {stroke:var(--dpm-ink);stroke-opacity:.1}
.dpm-map text {fill:var(--dpm-soft);font:var(--dsw-font-xxs-12,12px/1.4 system-ui,sans-serif);pointer-events:none}
.dpm-map .dpm-name {fill:var(--dpm-ink);font-weight:500;stroke:var(--dpm-bg);stroke-width:3px;paint-order:stroke}
.dpm-map circle {stroke:var(--dpm-bg);stroke-width:2px}
.dpm-map path {stroke-width:2.5px;fill-opacity:.16;stroke-linejoin:round;stroke-linecap:round}
.dpm-layers {padding:8px 10px 0;gap:4px}
.dpm-layers button {max-width:100%;display:inline-flex;align-items:center;flex-wrap:wrap;justify-content:flex-start;gap:6px}
.dpm-layers button[aria-pressed=true] {background:color-mix(in srgb,#168c81 8%,var(--dpm-bg))}
.dpm-layers button[aria-pressed=false] {color:var(--dpm-soft);text-decoration:line-through}
.dpm-layers button[aria-pressed=false] .dpm-dot {background:transparent;border:1px solid currentColor}
.dpm-dot {background:var(--dpm-color);height:9px;width:9px;box-sizing:border-box;border-radius:50%}
.dpm-label {min-width:0;flex:1;text-align:start}
.dpm-foot,.dpm-count,.dpm-status {color:var(--dpm-soft)}
.dpm-foot label {min-height:30px;cursor:pointer}
.dpm-foot input {margin:0}
.dpm-foot span {margin-inline-start:auto}
`

    return {
      inject: ['slots', 'locale', 'uiConversation'],
      apply(ctx) {
        // The rc.5 browser loader predates stylesheet manifests.
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = 'dsh-plugin-map'
          style.dataset.pluginCss = 'dsh-plugin-map/client/map.css'
          style.textContent = stylesheet
          document.head.appendChild(style)
          return () => style.remove()
        }, 'dsh-plugin-map: styles')
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-plugin-map: locale')
        ctx.effect(() => ctx.uiConversation.events.register(turnMap), 'dsh-plugin-map: turn data')
        ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail', id: 'community-map', locale: NS,
        }, TurnMap)), 'dsh-plugin-map: completed map')
        ctx.effect(() => ctx.slots.inject('tool.call.toolview', function* () {
          for (const key of ['map_view', 'map_search']) {
            yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: NS }, MapCard)
          }
        }), 'dsh-plugin-map: tool views')
      },
    }
  },
})
