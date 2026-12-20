import React from 'react'
import { createRoot } from 'react-dom/client'
import { Slider } from '@base-ui/react/slider'

class SliderBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <input type="range" aria-label={this.props.label} min="0" max={this.props.max} value={this.props.value} disabled={this.props.disabled} onChange={e => this.props.onChange?.(Number(e.target.value))} /> : this.props.children }
}
function Scrubber({ value = 0, max = 0, onChange, label = 'Event position', disabled = false }) {
  return <Slider.Root className="studio-slider" min={0} max={Math.max(1, max)} step={1}
    value={Math.min(max, Math.max(0, value))} disabled={disabled || max < 1}
    onValueChange={value => onChange?.(Array.isArray(value) ? value[0] : value)}>
    <Slider.Control className="studio-slider-control">
      <Slider.Track className="studio-slider-track">
        <Slider.Indicator className="studio-slider-fill" />
        <Slider.Thumb aria-label={label} aria-valuetext={`Step ${value + 1} of ${max + 1}`} className="studio-slider-thumb" />
      </Slider.Track>
    </Slider.Control>
  </Slider.Root>
}
export function mountScrubber(host, initial = {}) {
  host.replaceChildren()
  const root = createRoot(host)
  let props = initial
  const render = () => root.render(<SliderBoundary {...props}><Scrubber {...props} /></SliderBoundary>)
  render()
  return { update(next) { props = { ...props, ...next }; render() }, destroy() { root.unmount() } }
}
