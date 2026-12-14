import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, Pause, Play, RotateCcw } from 'lucide-react'
import { makePlacement, placementWeightLimit } from '../simulation/engine'
import type { Ranking, State } from '../simulation/engine'
import { costComponents, inbound, movement, movementAt, sampleHandling } from '../simulation/physics'
import type { Leg } from '../simulation/physics'
import type { Cargo, Rates, Slot } from '../simulation/types'

const phases: Record<Leg['phase'], { name: string; detail: string }> = {
  pallet: { name: 'Pallet transfer', detail: 'The rail pallet carries the load to the handoff while the stacker draws idle power.' },
  grip: { name: 'Spreader grip', detail: 'The stacker lowers the spreader and locks onto the container.' },
  lift: { name: 'Initial lift', detail: 'The stacker lifts the container clear of the pallet. A heavier load needs more lift energy.' },
  travel: { name: 'Aisle travel and hoist', detail: 'Aisle travel and hoisting overlap. The longer motion sets the travel time, with positioning time added.' },
  extend: { name: 'Sideways extension', detail: 'The spreader moves sideways into the rack at the selected row.' },
  'set-down': { name: 'Set-down', detail: 'The stacker lowers the load onto the shelf. Regeneration offsets part of the draw during lowering.' },
  release: { name: 'Release', detail: 'The spreader releases the container and lifts clear of it.' },
  retract: { name: 'Retraction', detail: 'The empty spreader returns to the aisle while the container stays in the rack.' },
}

const rateFields: { key: keyof Rates; label: string; unit: string }[] = [
  { key: 'electricity', label: 'Electricity rate', unit: 'AED/kWh' },
  { key: 'equipment', label: 'Equipment distance rate', unit: 'AED/km' },
  { key: 'time', label: 'Time rate', unit: 'AED/h' },
  { key: 'emissions', label: 'Emissions factor', unit: 'kg CO₂e/kWh' },
  { key: 'usd', label: 'Exchange rate', unit: 'USD/AED' },
]

const location = (slot: Slot) => `Rack ${slot.rack}, row ${slot.level}, column ${slot.bay}`

export default function PhysicsPlayback({ state, cargo, choices }: { state: State; cargo: Cargo; choices: Ranking[] }) {
  const [slotId, setSlotId] = useState(choices[0].slot.id)
  const [weight, setWeight] = useState(cargo.kg)
  const [rates, setRates] = useState(state.rates)
  const [speed, setSpeed] = useState(4)
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const elapsedRef = useRef(0)
  const slot = choices.find((choice) => choice.slot.id === slotId)?.slot ?? choices[0].slot
  const { cranes } = state.operation
  const { legs, steps, duration } = useMemo(() => {
    const { legs } = makePlacement(state.floor, { ...cargo, kg: weight }, slot)
    let duration = 0
    const steps = legs.map((leg) => {
      const start = duration
      duration += leg.seconds
      return { leg, start, end: duration }
    })
    return { legs, steps, duration }
  }, [state.floor, cargo, slot, weight])

  useEffect(() => {
    if (!playing) return
    const from = elapsedRef.current
    const started = performance.now()
    let frame: number
    function tick(now: number) {
      const next = Math.min(duration, from + (now - started) / 1000 * speed)
      elapsedRef.current = next
      setElapsed(next)
      if (next < duration) frame = requestAnimationFrame(tick)
      else setPlaying(false)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [duration, playing, speed])

  function seek(seconds: number) {
    setPlaying(false)
    elapsedRef.current = seconds
    setElapsed(seconds)
  }

  const complete = elapsed >= duration
  const { leg, start } = steps.find((step) => elapsed < step.end) ?? steps[steps.length - 1]
  const phase = phases[leg.phase]
  const phaseElapsed = Math.min(leg.seconds, elapsed - start)
  const fraction = phaseElapsed / leg.seconds
  const phaseTotals = movementAt([leg], phaseElapsed, cranes)
  const totals = movementAt(legs, elapsed, cranes)
  const { electricity, equipment, time } = costComponents(totals, rates)
  const aed = electricity + equipment + time
  const { cargoAt, craneAt } = sampleHandling(legs, elapsed)
  const aisleSpan = slot.x - inbound[0]
  const maxHeight = Math.max(...state.cells.map((cell) => cell.y)) + 1.6
  const x = (value: number) => `${100 * (value - inbound[0]) / aisleSpan}%`
  const y = (value: number) => `${100 * value / maxHeight}%`
  const lift = leg.energy.lift * fraction
  const idle = movement([leg], cranes).kwh - leg.kwh

  return <section className="physics-playback" aria-label="Placement playback">
    <div>
      <h3>Placement playback</h3>
      <p>Follow a simulated move and change the target slot, container weight, or rates. The model spreads each phase’s energy and distance over its duration.</p>
    </div>
    <div className="physics-settings">
      <label>Target slot
        <select value={slot.id} onChange={(event) => {
          const next = choices.find((choice) => choice.slot.id === event.currentTarget.value)?.slot
          if (!next) return
          setSlotId(next.id)
          setWeight(Math.min(weight, placementWeightLimit(cargo.size, next)))
          seek(0)
        }}>
          {choices.map(({ slot }, index) => <option key={slot.id} value={slot.id}>
            {location(slot)}{index === 0 ? ' (recommended)' : ''}
          </option>)}
        </select>
      </label>
      <label>
        <span>Container weight <strong>{(weight / 1000).toFixed(1)} t</strong></span>
        <input type="range" min={7000} max={placementWeightLimit(cargo.size, slot)} step={100}
          value={weight} aria-label="Container weight" aria-valuetext={`${weight / 1000} tonnes`} onChange={(event) => {
            setWeight(event.currentTarget.valueAsNumber)
            seek(0)
          }}/>
      </label>
      <label>Playback speed
        <select value={speed} onChange={(event) => setSpeed(Number(event.currentTarget.value))}>
          <option value={1}>1× real time</option><option value={4}>4× demo speed</option>
        </select>
      </label>
    </div>

    <div className="physics-display">
      <div className="physics-elevation">
        <div className="physics-elevation-caption"><strong>Container side view</strong><span>Height and aisle travel</span></div>
        <div className="physics-elevation-grid" aria-hidden="true">
          <div className="physics-elevation-area">
            <span className="physics-slot-marker" style={{ left: x(slot.x), bottom: y(slot.y) }}/>
            <span className="physics-crane-marker" style={{ left: x(craneAt[0]) }}/>
            <span className="physics-cargo-marker" style={{ left: x(cargoAt[0]), bottom: y(cargoAt[1]) }}><Box size={15}/></span>
          </div>
        </div>
        <div className="physics-elevation-caption"><span>Inbound</span><span>{aisleSpan.toFixed(1)} m to target slot</span></div>
        <p>Load height <strong>{cargoAt[1].toFixed(2)} m</strong> · Side extension <strong>{Math.abs(craneAt[2]).toFixed(2)} m</strong></p>
      </div>
      <dl className="physics-totals" aria-label="Running totals">
        <div><dt>Energy drawn</dt><dd>{totals.kwh.toFixed(3)} <small>kWh</small></dd></div>
        <div><dt>Estimated cost</dt><dd>{aed.toFixed(3)} <small>AED</small></dd><dd className="physics-fx">{(aed * rates.usd).toFixed(3)} USD</dd></div>
        <div><dt>Estimated emissions</dt><dd>{(totals.kwh * rates.emissions).toFixed(3)} <small>kg CO₂e</small></dd></div>
      </dl>
    </div>

    <div className="physics-controls">
      <button type="button" className="button primary" onClick={() => {
        if (playing) setPlaying(false)
        else {
          if (complete) seek(0)
          setPlaying(true)
        }
      }}>{playing ? <Pause size={15}/> : <Play size={15}/>} {playing ? 'Pause' : complete ? 'Replay placement' : 'Play placement'}</button>
      <button type="button" className="icon-button" aria-label="Reset playback" title="Reset playback" disabled={elapsed === 0 && !playing}
        onClick={() => seek(0)}><RotateCcw size={15}/></button>
      <label className="physics-timeline">
        <span>Simulated time <strong>{elapsed.toFixed(1)} / {duration.toFixed(1)} s</strong></span>
        <input type="range" min={0} max={100} step="any" value={elapsed / duration * 100}
          aria-label="Simulated time" aria-valuetext={`${elapsed.toFixed(1)} of ${duration.toFixed(1)} seconds`}
          onChange={(event) => seek(event.currentTarget.valueAsNumber / 100 * duration)}/>
      </label>
    </div>

    <div className="physics-phase">
      <h4 role="status">{complete ? 'Placement complete' : phase.name}</h4>
      <p>{complete ? 'The container is in the rack. Scrub back to inspect any step.' : phase.detail}</p>
      <div className="physics-breakdown">
        <div>
          <h4>Energy this phase</h4>
          <dl>
            <div><dt>{leg.equipment === 'tray' ? 'Pallet drive' : 'Crane traction'}</dt><dd>{(leg.energy.drive * fraction).toFixed(4)} kWh</dd></div>
            <div><dt>{leg.energy.lift < 0 ? 'Regeneration credit' : 'Hoist draw'}</dt><dd>{lift.toFixed(4)} kWh</dd></div>
            <div><dt>{leg.equipment === 'tray' ? 'Powered idle' : 'Crane auxiliaries'}</dt><dd>{((idle + leg.energy.auxiliary) * fraction).toFixed(4)} kWh</dd></div>
            <div><dt>Net energy drawn</dt><dd>{phaseTotals.kwh.toFixed(4)} kWh</dd></div>
          </dl>
        </div>
        <div>
          <h4>Cost so far</h4>
          <dl>
            <div><dt>Electricity</dt><dd>{electricity.toFixed(3)} AED</dd></div>
            <div><dt>Equipment distance</dt><dd>{equipment.toFixed(3)} AED</dd></div>
            <div><dt>Operating time</dt><dd>{time.toFixed(3)} AED</dd></div>
          </dl>
        </div>
      </div>
    </div>

    <details className="physics-rates">
      <summary>Adjust cost and emissions rates</summary>
      <div className="physics-settings">
        {rateFields.map(({ key, label, unit }) => <label key={key}>{label} ({unit})
          <input type="number" min={0} step="any" defaultValue={rates[key]} onChange={(event) => {
            const value = event.currentTarget.valueAsNumber
            if (Number.isFinite(value) && value >= 0) setRates((current) => ({ ...current, [key]: value }))
          }} onBlur={(event) => {
            if (!event.currentTarget.validity.valid || event.currentTarget.value === '') {
              event.currentTarget.value = String(rates[key])
            }
          }}/>
        </label>)}
      </div>
    </details>
  </section>
}
