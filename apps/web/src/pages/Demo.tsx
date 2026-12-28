import { startLandingAnalytics } from "../landingAnalytics";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Box, CalendarDays, ChevronDown, CircleHelp, Clock3, Factory, Gauge, Info,
  Maximize, Minimize, RotateCcw, Settings2, Sparkles, X, Zap } from 'lucide-react'
import { useStore } from 'zustand'
import { category, DAY, dubaiDate, dwellCutoffs, formatDubai } from '../intelligence/inference'
import type { Bundle, Prediction } from '../intelligence/inference'
import { changeConditions, conditions, evaluate, incomingCargo, initialize, makePickup, nextCompatiblePickup,
  occupied, partialPickup, partialPlacement, placementRestriction, placementWeights, projectedRetrieval, setSlotRestriction } from '../simulation/engine'
import type { Decision, Plan, Ranking, State, Stored } from '../simulation/engine'
import { cost, movement } from '../simulation/physics'
import type { Leg } from '../simulation/physics'
import { createSession } from '../simulation/session'
import type { Cargo, DemoData, Operating, Rack, Rates, Slot } from '../simulation/types'
import type { Animation, Camera } from '../three/FacilityView'

const View = lazy(() => import('../three/FacilityView'))
const steps = { arrived: 1, predicted: 2, placed: 3 }
const actions = { arrived: 'Predict', predicted: 'Place container', placed: 'Next container' }
const titles = { arrived: 'Container arrives', predicted: 'AI prediction', placed: 'Container placed' }
const handlingLabels: Record<Leg['phase'], string> = {
  pallet: 'Rail pallet moving',
  grip: 'Spreader locking onto container',
  lift: 'Lifting clear of support',
  travel: 'Stacker travelling and hoisting',
  extend: 'Spreader extending sideways',
  'set-down': 'Setting container down',
  release: 'Spreader releasing container',
  retract: 'Spreader retracting into aisle',
}
const signed = (value: number, decimals: number) => `${value > .0001 ? '+' : value < -.0001 ? '−' : ''}${Math.abs(value).toFixed(decimals)}`
const slotLabel = (slot: Slot) => `Rack ${slot.rack} · Row ${slot.level} · Column ${String(slot.bay).padStart(2, '0')}`

function PredictionCard({ prediction, previous }: { prediction: Prediction; previous: Prediction | undefined }) {
  return <>
    <div className="prediction-number">{prediction.days.toFixed(1)} <small>days</small></div>
    <p className="pickup-label">AI pickup forecast · {formatDubai(prediction.pickup)}</p>
    <div className="prediction-meta"><span className="chip blue">{prediction.category} mover</span><span>{prediction.event}</span></div>
    {previous && previous.days !== prediction.days && <p className="impact-change">Prior conditions {previous.days.toFixed(2)} d · {signed(prediction.days - previous.days, 2)} d</p>}
  </>
}

const inputDescriptions: Partial<Record<string, (input: number, data: DemoData) => string | undefined>> = {
  'Receiver dwell': () => 'Days',
  'Receiver profile': (input, data) => data.receivers[input]?.name ?? 'Unknown vendor',
  Commodity: (input, data) => data.commodities[input],
  'Trade lane': (input, data) => [data.ports[input], data.destinations[input]].filter(Boolean).join(' → '),
  'Container size': () => 'Feet',
  'Gross weight': () => 'Tonnes',
  'Handling type': (input) => ['Dry', 'Refrigerated', 'Hazardous'][input],
  Priority: (input) => ['Standard', 'Elevated', 'Urgent'][input],
  'Customs clearance': (input) => ['Customs-ready', 'Customs review'][input],
  Month: (input) => new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, input - 1)),
  'Day of week': (input) => ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][input],
  'Seasonal window': (input, data) => data.eventNames[input],
}

const inputHelp: Partial<Record<string, string>> = {
  'Receiver dwell': 'How long this vendor’s containers usually stay. The model uses it as a guide for this shipment.',
  'Receiver pickup reliability': 'How often this vendor picks up on time. The model uses it to estimate pickup delay.',
  'Receiver profile': 'The vendor’s model ID. It lets the model recognize pickup patterns specific to that vendor.',
  Commodity: 'The type of goods in the container. The model learns which goods tend to stay longer.',
  'Trade lane': 'The shipment’s origin-to-destination route. The model learns how dwell varies across routes.',
  'Container size': 'The container length in feet. It helps the model learn whether dwell differs by size.',
  'Gross weight': 'The loaded container’s weight in tonnes. The model can account for dwell patterns associated with heavier loads.',
  'Handling type': 'Dry, refrigerated or hazardous cargo. The model uses it to account for different handling needs.',
  Priority: 'How urgently the shipment should be handled. The model uses it to estimate how soon pickup may happen.',
  'Customs clearance': 'Whether the shipment is customs-ready or under review. It helps the model account for possible clearance delays.',
  Month: 'The arrival month. The model learns seasonal patterns that recur across the year.',
  'Day of week': 'The arrival weekday. The model uses it to capture weekly patterns in pickup activity.',
  'Seasonal window': 'The holiday or demand period around arrival. The model learns how dwell varies during those periods.',
  'Days to event': 'Days until the event begins. The model uses this to capture changes ahead of the event.',
  'Days after event': 'Days since the event began. The model uses this to distinguish earlier and later stages of the event.',
  'Inbound pressure': 'Vessel traffic pressure adjusted for seasonal peaks. It signals how busy the yard may get with incoming cargo.',
  'Terminal occupancy': 'How full the yard is. It gives the model a signal for storage space pressure.',
  'Truck pickup capacity': 'How much cargo trucks can collect. It lets the model account for pickups taking longer when capacity is tight.',
  'Vessel arrival pressure': 'How heavy expected vessel traffic is. The model uses it as a signal for incoming workload.',
  'Crane availability': 'The share of cranes available. It helps the model account for limits on handling capacity.',
  Congestion: 'How backed up the terminal is. The model uses it to estimate how yard traffic may affect pickup timing.',
}

// The exported model lists features in the same order as the inference vector.
const inputGroups = [
  { label: 'Vendor', start: 0, end: 3 },
  { label: 'Shipment', start: 3, end: 10 },
  { label: 'Calendar', start: 10, end: 15 },
  { label: 'Terminal conditions', start: 15 },
]

function positionInputTooltip(tooltip: HTMLElement, trigger: Element) {
  const anchor = trigger.getBoundingClientRect()
  const { offsetWidth, offsetHeight } = tooltip
  const edge = 8
  const left = Math.max(edge, Math.min(anchor.left, window.innerWidth - offsetWidth - edge))
  const top = anchor.bottom + offsetHeight <= window.innerHeight - edge
    ? anchor.bottom : Math.max(edge, anchor.top - offsetHeight)
  tooltip.style.left = `${left}px`
  tooltip.style.top = `${top}px`
}

function InputTooltip({ feature, explanation }: { feature: string; explanation: string }) {
  const id = useId()
  const tooltip = useRef<HTMLSpanElement>(null)

  function open(trigger: HTMLButtonElement) {
    const tip = tooltip.current
    if (!tip || tip.matches(':popover-open')) return
    tip.showPopover()
    positionInputTooltip(tip, trigger)
  }

  return <span className="prediction-input-help" onPointerLeave={(event) => {
    if (event.pointerType !== 'touch') tooltip.current?.hidePopover()
  }}>
    <button type="button" aria-label={`About ${feature}`} aria-describedby={id}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') open(event.currentTarget) }}
      onFocus={(event) => open(event.currentTarget)} onBlur={() => tooltip.current?.hidePopover()}
      onClick={(event) => open(event.currentTarget)} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !tooltip.current?.matches(':popover-open')) return
        event.preventDefault()
        tooltip.current.hidePopover()
      }}><Info size={15} aria-hidden="true"/></button>
    <span ref={tooltip} id={id} role="tooltip" popover="auto" className="prediction-input-tooltip">{explanation}</span>
  </span>
}

function InputDetailsDialog({ triggerLabel, title, description, children }: {
  triggerLabel: string; title: string; description: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [showInputs, setShowInputs] = useState(false)

  return <>
    <button type="button" className="button prediction-inputs-trigger" aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal()
      setShowInputs(true)
    }}>{triggerLabel}</button>
    <dialog ref={dialog} className="prediction-inputs-dialog" aria-labelledby={titleId} onClose={() => setShowInputs(false)}>
      <header className="prediction-inputs-header">
        <div>
          <h2 id={titleId}>{title}</h2>
          <p>{description}</p>
        </div>
        <button type="button" className="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {showInputs && children}
    </dialog>
  </>
}

function InputValues({ label, valueLabel, children }: { label: string; valueLabel: string; children: ReactNode }) {
  return <div className="prediction-inputs-scroll" role="region" aria-label={label} tabIndex={0} onScroll={(event) => {
    const area = event.currentTarget
    const tip = area.querySelector<HTMLElement>(':popover-open')
    const trigger = tip?.previousElementSibling
    if (!tip || !trigger) return
    const bounds = area.getBoundingClientRect()
    const anchor = trigger.getBoundingClientRect()
    if (anchor.top < bounds.top || anchor.bottom > bounds.bottom) tip.hidePopover()
    else positionInputTooltip(tip, trigger)
  }}>
    <div className="prediction-input-columns" aria-hidden="true"><span>Parameter</span><span>{valueLabel}</span></div>
    {children}
  </div>
}

type InputRow = {
  label: string; value: number | string; detail?: string; explanation?: string; highlighted?: boolean
}

function InputGroup({ label, rows, itemLabel = 'inputs', valueLabel = 'Model value', note }: {
  label: string; rows: InputRow[]; itemLabel?: string; valueLabel?: string; note?: string
}) {
  return <details className="prediction-input-group" open>
    <summary>
      <ChevronDown size={15} aria-hidden="true"/>
      <span>{label}</span>
      <small>{rows.length} {itemLabel}</small>
    </summary>
    {note && <p className="prediction-input-note">{note}</p>}
    <table aria-label={`${label} ${itemLabel}`}>
      <colgroup><col/><col/></colgroup>
      <thead><tr><th scope="col">Parameter</th><th scope="col">{valueLabel}</th></tr></thead>
      <tbody>
        {rows.map(({ label: feature, value, detail, explanation, highlighted }) =>
          <tr key={feature} data-largest-impact={highlighted}>
            <th scope="row" aria-label={feature}>
              <div className="prediction-parameter">
                <span>{feature}</span>
                {explanation && <InputTooltip feature={feature} explanation={explanation}/>}
              </div>
            </th>
            <td><code>{value}</code>{detail && <small>{detail}</small>}</td>
          </tr>)}
      </tbody>
    </table>
  </details>
}

function PredictionInputs({ prediction, features, data, vendor }: {
  prediction: Prediction; features: readonly string[]; data: DemoData; vendor: string
}) {
  const inputs = new Map(prediction.sensitivity.map(({ feature, input }) => [feature, input]))
  const [strongest] = prediction.sensitivity
  const largestImpact = strongest && Math.abs(strongest.days) >= .005 ? strongest : undefined

  return <InputDetailsDialog triggerLabel="View model inputs" title="Prediction inputs"
    description={`${vendor} · ${prediction.days.toFixed(1)} days estimated dwell`}>
    <div className="prediction-input-impact">
      {largestImpact ? <>
        <p><strong>Largest impact</strong> <span>{largestImpact.feature} · {signed(largestImpact.days, 2)} days</span></p>
        <p>Compared with this input’s training median, with every other value held fixed.</p>
      </> : <p>No individual input materially changed the estimate compared with its training median.</p>}
    </div>
    <InputValues label="Model input values" valueLabel="Model value">
      {inputGroups.map(({ label, start, end }) => <InputGroup key={label} label={label}
        rows={features.slice(start, end).map((feature) => {
          const input = inputs.get(feature)
          return { label: feature, value: input ?? '—', detail: input === undefined ? undefined : inputDescriptions[feature]?.(input, data),
            explanation: inputHelp[feature], highlighted: feature === largestImpact?.feature }
        })}/>)}
    </InputValues>
  </InputDetailsDialog>
}

const eligibilityChecks = [
  ['Occupied', 'A container already occupies this cell.'],
  ['Restricted cell', 'The cell is marked out of service.'],
  ['Rack crane unavailable', 'The current crane setup cannot reach the rack.'],
  ['Container size', 'The cell must support the container’s 20-foot or 40-foot length.'],
  ['Weight limit', 'The gross weight must fit both the cell limit and the handling limit for this container size.'],
  ['Reefer power required', 'Refrigerated containers need a powered cell.'],
  ['Hazardous segregation', 'Hazardous cargo requires a designated cell. These cells are reserved for hazardous cargo.'],
  ['Reserved for urgent cargo', 'Only urgent cargo can use these reserved cells.'],
] as const

const scoreFactors = [
  { key: 'retrieval', label: 'Retrieval', explanation: 'Favors shorter, less energy-intensive pickups. Urgent containers place more weight on retrieval.' },
  { key: 'placement', label: 'Placement', explanation: 'Favors shorter crane and pallet travel and lower energy use during storage.' },
  { key: 'capacity', label: 'Capacity', explanation: 'As inbound demand rises, the engine protects close bays for urgent cargo and powered cells for refrigerated cargo.' },
  { key: 'workload', label: 'Rack workload', explanation: 'Adds a penalty to racks that have handled a larger share of moves so far.' },
  { key: 'sla', label: 'Pickup service risk', explanation: 'Penalizes long retrievals more heavily when pickup urgency is high.' },
] as const

const percentage = (value: number) => `${(100 * value).toFixed(0)}%`
const priorityLabels = ['Standard', 'Elevated', 'Urgent']
const handlingLabelsByType = { dry: 'Dry', reefer: 'Refrigerated', hazard: 'Hazardous' }

function PlacementInputs({ decision, cargo, choice }: { decision: Decision; cargo: Cargo; choice: Ranking | undefined }) {
  const recommended = decision.choices[0]
  const explained = choice ?? recommended
  const largestContribution = explained && explained.score > 0
    ? scoreFactors.reduce((largest, factor) => explained.components[factor.key] > explained.components[largest.key] ? factor : largest)
    : undefined
  const description = explained
    ? `${explained === recommended ? 'Recommended slot' : 'Custom slot'} · ${slotLabel(explained.slot)}`
    : 'No compatible slot'
  const ruledOut = Object.values(decision.rejected).reduce((count, rejected) => count + rejected, 0)
  const { priority, truckCapacity, urgency, rackMoves, totalMoves } = decision.rankingInputs
  const { arrivals, week, pressure } = decision.forecast
  const forecastRows: InputRow[] = [
    { label: 'Predicted dwell', value: `${decision.prediction.days.toFixed(2)} days`,
      explanation: 'Expected time from arrival to pickup. A shorter stay makes quick retrieval more important.' },
    { label: 'Handling priority', value: priorityLabels[priority] ?? priority,
      explanation: 'Higher handling priority raises pickup urgency and can unlock urgent-only cells.' },
    { label: 'Truck pickup capacity', value: percentage(truckCapacity),
      explanation: 'When fewer truck pickup resources are available, the engine puts more emphasis on quick access.' },
    { label: 'Pickup urgency', value: percentage(urgency),
      explanation: 'Combines predicted dwell, handling priority and truck pickup capacity to adjust retrieval, capacity and service risk.' },
    { label: 'Next 24-hour arrivals', value: arrivals.toFixed(1), detail: 'containers',
      explanation: 'The short-term arrival forecast contributes to how much capacity the engine preserves.' },
    { label: 'Next 7-day arrivals', value: week.toFixed(1), detail: 'containers',
      explanation: 'The seven-day arrival forecast adds a longer-term demand signal to the capacity score.' },
    { label: 'Inbound demand pressure', value: percentage(pressure),
      explanation: 'Combines the arrival forecasts relative to facility capacity. Higher pressure makes it more important to preserve useful cells.' },
  ]
  const scoreMetrics: Partial<Record<keyof Ranking['components'], string>> | undefined = explained && {
    retrieval: `${explained.retrieval.seconds.toFixed(1)} s · ${explained.retrieval.kwh.toFixed(2)} kWh`,
    placement: `${explained.placement.metres.toFixed(1)} m · ${explained.placement.kwh.toFixed(2)} kWh`,
    capacity: explained.slot.reefer ? 'Powered cell' : 'Unpowered cell',
    workload: `${rackMoves[explained.slot.rack]} of ${totalMoves} prior moves`,
  }

  return <InputDetailsDialog triggerLabel="View placement inputs" title="Slot placement inputs" description={description}>
    <div className="prediction-input-impact">
      {explained && largestContribution && <p><strong>Largest contribution</strong>{' '}
        <span>{largestContribution.label} · {explained.components[largestContribution.key].toFixed(3)}
          {' '}({percentage(explained.components[largestContribution.key] / explained.score)} of total)</span>
      </p>}
      <p><strong>{decision.choices.length} compatible</strong> <span>· {ruledOut} ruled out</span></p>
      {explained ? <p>Placement score {explained.score.toFixed(3)}. Lower scores rank higher.</p>
        : <p>A cell must pass the compatibility checks before it can receive a score.</p>}
    </div>
    <InputValues label="Slot placement values" valueLabel="Value">
      <InputGroup label="Slot compatibility" itemLabel="checks" valueLabel="Cells ruled out"
        note={`${cargo.size} ft · ${(cargo.kg / 1000).toFixed(1)} t · ${handlingLabelsByType[cargo.kind]}. Each cell is counted under its first failed check.`}
        rows={eligibilityChecks.map(([label, explanation]) => ({ label, explanation, value: decision.rejected[label] ?? 0 }))}/>
      <InputGroup label="Forecasts and pickup urgency" valueLabel="Current value" rows={forecastRows}/>
      <InputGroup label="Slot scoring" itemLabel="factors" valueLabel="Score contribution"
        note="Base weights show how the engine balances each factor. The contributions add up to the slot’s score."
        rows={scoreFactors.map(({ key, label, explanation }) => ({
          label, explanation, value: explained?.components[key].toFixed(3) ?? '—',
          detail: [`${percentage(placementWeights[key])} base weight`, scoreMetrics?.[key]].filter(Boolean).join(' · '),
          highlighted: key === largestContribution?.key,
        }))}/>
    </InputValues>
  </InputDetailsDialog>
}

function Factors({ prediction }: { prediction: Prediction }) {
  const factors = prediction.sensitivity.filter(({ days }) => Math.abs(days) >= .005)
  return <section className="side-section">
    <h2>Why this prediction?</h2>
    {!factors.length && <p className="muted">These reference inputs produced no material changes.</p>}
    {factors.slice(0,3).map(({ feature, days }) => <div className="factor" key={feature}>
      <span>{feature}</span><strong className={days < 0 ? 'green-text' : 'amber-text'}>{signed(days,2)} d</strong>
    </div>)}
    <details><summary>Model details</summary>
      <p>Each value compares the current inference with one input replaced by its training-median reference. Effects can overlap.</p>
      {prediction.low !== null && prediction.high !== null && <p>Synthetic 90% target interval · {prediction.low.toFixed(1)}–{prediction.high.toFixed(1)} d</p>}
      {factors.slice(3).map(({ feature, days }) => <div className="factor" key={feature}><span>{feature}</span><strong>{signed(days,2)} d</strong></div>)}
      <p>{prediction.version} · {prediction.durationMs.toFixed(1)} ms including sensitivity</p>
    </details>
  </section>
}

function Impact({ state }: { state: State }) {
  const actual = state.floor.metrics
  const baseline = state.baseline.metrics
  const aed = cost(actual, state.rates)
  const estimate = projectedRetrieval(state.cells, state.floor, state.operation)
  const baselineEstimate = projectedRetrieval(state.cells, state.baseline, state.operation)
  const retrievalDiff = estimate !== null && baselineEstimate !== null ? estimate - baselineEstimate : null
  const energyDiff = actual.kwh - baseline.kwh
  const aedDiff = aed - cost(baseline, state.rates)
  return <section className="impact-strip" aria-label="Business impact">
    <div><Zap size={15}/><span>Energy used</span><strong>{actual.kwh.toFixed(2)} <small>kWh</small></strong>
      <small>{signed(energyDiff,2)} kWh vs first available{actual.placements !== baseline.placements && ' · different placements'}</small></div>
    <div><Clock3 size={15}/><span>Est. retrieval</span><strong>{estimate === null ? '—' : estimate.toFixed(0)} <small>s</small></strong>
      <small>{retrievalDiff === null ? 'Mean for accessible inventory' : `${signed(retrievalDiff,1)} s vs first available · accessible inventory`}</small></div>
    <div><Gauge size={15}/><span>Operating cost</span><strong>{aed.toFixed(2)} <small>AED</small></strong>
      <small>{signed(aedDiff,2)} AED vs first available · USD {(aed * state.rates.usd).toFixed(2)}</small></div>
    <div><Box size={15}/><span>Storage occupancy</span><strong>{state.floor.inventory.length}<small> / {state.capacity} cells</small></strong>
      <small>{actual.moves} {actual.moves === 1 ? 'move' : 'moves'} · {(actual.kwh * state.rates.emissions).toFixed(2)} kg CO₂e est.</small></div>
  </section>
}

const dwellColors = {
  Fast: { color: 'Blue', range: `Under ${dwellCutoffs.fast} days` },
  Medium: { color: 'Yellow', range: `${dwellCutoffs.fast} to under ${dwellCutoffs.long} days` },
  Long: { color: 'Red', range: `${dwellCutoffs.long} days or more` },
}

function StoredContainerDetails({ item, slot, vendor, clock, close }: {
  item: Stored; slot: Slot; vendor: string; clock: number; close: () => void
}) {
  const band = category(item.days)
  const { color, range } = dwellColors[band]
  return <section className="container-inspection" aria-label="Selected container details">
    <div className="inspection-heading">
      <div><h2>{item.cargo.id}</h2><p>{slotLabel(slot)}{slot.blocked && ' · Restricted'}</p></div>
      <button type="button" className="icon-button" aria-label="Close container details" onClick={close}><X size={14}/></button>
    </div>
    <dl className="inspection-fields">
      <div className="inspection-wide"><dt>Vendor</dt><dd>{vendor}</dd></div>
      <div><dt>Added to storage</dt>
        <dd><time dateTime={new Date(item.arrived).toISOString()}>{formatDubai(item.arrived)}</time></dd></div>
      <div><dt>Scheduled pickup</dt>
        <dd><time dateTime={new Date(item.ready).toISOString()}>{formatDubai(item.ready)}</time></dd></div>
      <div><dt>Stored so far</dt><dd>{((clock - item.arrived) / DAY).toFixed(1)} days</dd></div>
      <div><dt>Until pickup due</dt><dd>{item.ready <= clock ? 'Due now' : `${((item.ready - clock) / DAY).toFixed(1)} days`}</dd></div>
      <div className="inspection-wide"><dt>AI pickup forecast</dt><dd>{formatDubai(item.arrived + item.days * DAY)}</dd></div>
      <div className="inspection-wide"><dt>Predicted dwell at arrival</dt><dd>{item.days.toFixed(2)} days</dd>
        <dd className="inspection-color" data-dwell={band}>{color} · {band} ({range})</dd></div>
    </dl>
  </section>
}

export default function Demo({ data, bundle }: { data: DemoData; bundle: Bundle }) {
  useEffect(() => {
    if (import.meta.env.PROD) return startLandingAnalytics(import.meta.env.VITE_GA_MEASUREMENT_ID);
  }, []);
  const session = useMemo(() => createSession(initialize(data, bundle)), [data, bundle])
  const { state, history, commit, previous, reset } = useStore(session)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [animations, setAnimations] = useState(true)
  const [animation, setAnimation] = useState<Animation>()
  const [handlingPhase, setHandlingPhase] = useState<Leg['phase']>()
  const [camera, setCamera] = useState<Camera>('isometric')
  const [cameraVersion, setCameraVersion] = useState(0)
  const [map, setMap] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [settings, setSettings] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const locked = useRef(false)
  const mounted = useRef(true)
  const finishMovement = useRef<(() => void) | undefined>(undefined)
  const blocked = state.step === 'predicted' && !state.decision?.choices.length
  const hasNext = state.cargoIndex + 1 < data.incoming.length
  const recommended = state.decision?.choices[0]
  const choice = state.override ? state.decision?.choices.find((item) => item.slot.id === state.override) : recommended
  const manualSlot = state.cells.find((cell) => cell.id === state.override)
  const position = manualSlot ?? recommended?.slot ?? state.cells[0]
  const current = incomingCargo(state, data)!
  const vendor = data.receivers[current.receiver]?.name ?? 'Unknown vendor'
  const cells = useMemo(() => occupied(state.floor), [state.floor])
  const operating = conditions(state)
  const selectionError = state.step === 'predicted' && manualSlot && placementRestriction(current, manualSlot, operating, cells)
  const emptyCellRestrictions: Record<string, number> = {}
  if (blocked) {
    for (const slot of state.cells) {
      if (cells.has(slot.id)) continue
      const reason = placementRestriction(current, slot, operating, cells)
      if (reason) emptyCellRestrictions[reason] = (emptyCellRestrictions[reason] ?? 0) + 1
    }
  }
  const compatiblePickup = blocked ? nextCompatiblePickup(state, data) : undefined
  const picked = state.cells.find((cell) => cell.id === selected)
  const selectedCargo = selected ? cells.get(selected) : undefined
  const due = state.floor.inventory.filter((item) => item.ready <= state.clock)
    .find((item) => makePickup(state.cells, state.floor, item, state.operation))
  const target = animation?.plan.target ?? (state.step === 'predicted' ? choice?.slot : undefined)
  const stackerStatus = state.operation.cranes === 2 ? 'Online' :
    state.operation.cranes === 1 ? (state.operation.id === 'reduced' ? 'Rack B only' : 'Rack A only') : 'Offline'
  const withPrediction = state.step === 'predicted' || state.step === 'placed'
  const label = blocked
    ? compatiblePickup ? compatiblePickup.ready > state.clock ? 'Advance to pickup' : 'Free a cell' : 'Hold and continue'
    : state.step === 'placed' ? actions.placed : `Next · ${actions[state.step]}`

  useEffect(() => {
    mounted.current = true
    const isFullscreen = () => setFullscreen(document.fullscreenElement?.id === 'root')
    document.addEventListener('fullscreenchange', isFullscreen)
    return () => {
      mounted.current = false
      finishMovement.current?.()
      document.removeEventListener('fullscreenchange', isFullscreen)
    }
  }, [])

  useEffect(() => {
    if (!animation) return
    const total = movement(animation.plan.legs).seconds
    const elapsed = performance.now() - animation.start
    let seconds = 0
    const timers = animation.plan.legs.map((leg) => {
      const at = seconds / total * animation.duration - elapsed
      seconds += leg.seconds
      return window.setTimeout(() => setHandlingPhase(leg.phase), Math.max(0, at))
    })
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [animation])

  async function attempt(run: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setMessage('')
    try {
      await run()
    } catch (error: unknown) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      locked.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function animate(plan: Plan) {
    if (!animations || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const duration = Math.max(5400, Math.min(8200, movement(plan.legs).seconds * 180))
    setHandlingPhase(plan.legs[0].phase)
    setAnimation({ plan, duration, start: performance.now() })
    await new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timer)
        finishMovement.current = undefined
        resolve()
      }
      const timer = window.setTimeout(finish, duration)
      finishMovement.current = finish
    })
    if (mounted.current) setAnimation(undefined)
  }

  function advanceContainer(notice = '') {
    if (!hasNext) return
    commit({ ...state, step: 'arrived', cargoIndex: state.cargoIndex + 1, decision: null,
      comparison: undefined, override: undefined, priorityOverride: undefined, notice })
  }

  function next() {
    if (blocked) {
      if (compatiblePickup) collect(compatiblePickup, Math.max(state.clock, compatiblePickup.ready))
      else advanceContainer(`${current.id} held outside the racks.`)
      return
    }
    void attempt(async () => {
      if (state.step === 'arrived') {
        const decision = evaluate(state, data, bundle)
        if (decision) commit({ ...state, step: 'predicted', decision })
      } else if (state.step === 'predicted' && choice) {
        const action = partialPlacement(state, data, choice)
        await animate(action.plan)
        if (!mounted.current) return
        commit(action.next)
      } else if (state.step === 'placed') advanceContainer()
    })
  }

  function context(operation: Operating, date: string) {
    if (!date || date < data.dateMin || date > data.dateMax) return
    void attempt(async () => {
      const changed = changeConditions(state, operation, date, data, bundle)
      if (changed === state) {
        setMessage('Start a new session to move the clock before a completed operation.')
        return
      }
      if (state.step === 'predicted') {
        commit({ ...changed, step: 'predicted', comparison: state.decision?.prediction, decision: evaluate(changed, data, bundle) })
      } else commit(changed)
    })
  }

  function setPriority(priority: number) {
    if (priority === current.priority) return
    const updated = { ...state, priorityOverride: priority, notice: '' }
    commit(state.step === 'predicted'
      ? { ...updated, comparison: state.decision?.prediction, decision: evaluate(updated, data, bundle) }
      : updated)
  }

  function setPosition(change: Partial<Pick<Slot, 'rack' | 'level' | 'bay'>>) {
    const wanted = { ...position, ...change }
    const cells = state.cells.filter((cell) => cell.rack === wanted.rack)
    const next = cells.find((cell) => cell.level === wanted.level && cell.bay === wanted.bay) ??
      cells.find((cell) => cell.level === wanted.level) ?? cells[0]
    if (next) commit({ ...state, override: next.id })
  }

  function collect(item: Stored, dispatchAt = state.clock) {
    void attempt(async () => {
      const pickup = partialPickup(state, data, bundle, item, dispatchAt)
      if (!pickup) return
      await animate(pickup.plan)
      if (mounted.current) commit(pickup.next)
    })
  }

  function restrictSlot(id: string, restricted: boolean) {
    if (!locked.current) commit(setSlotRestriction(state, data, id, restricted))
  }

  const changeRates = (key: keyof Rates, value: number) => commit({ ...state, rates: { ...state.rates, [key]: value } })
  return <div className="demo-shell">
    <section className="twin-panel" aria-label="Facility viewer">
      <div className="viewport"><Suspense fallback={<div className="view-status">Preparing 3D facility…</div>}>
        <View data={data} state={state} target={target} selected={selected} onSelect={setSelected}
            camera={camera} cameraVersion={cameraVersion} animation={animation} manualTarget={!!state.override}
            map={map} busy={busy} onRestrictSlot={restrictSlot}/>
      </Suspense></div>
    </section>

    <div className="demo-hud">
      <div className="view-controls">
        <div className="context-bar hud-card">
          <label><CalendarDays size={17}/><span><small>Scenario date · GST</small>
            <input aria-label="Simulation date" type="date" min={data.dateMin} max={data.dateMax} value={dubaiDate(state.clock)}
              disabled={busy} onChange={(e) => context(state.operation, e.currentTarget.value)}/></span></label>
          <label><Factory size={17}/><span><small>Operating scenario</small>
            <select aria-label="Operating scenario" value={state.operation.id} disabled={busy} onChange={(e) => {
              const selected = data.scenarios.find((entry) => entry.id === e.currentTarget.value)
              if (selected) context(selected, dubaiDate(state.clock))
            }}>{data.scenarios.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></span></label>
          <div className="crane-status"><span className={state.operation.cranes === 2 ? 'status-light' : 'status-light amber'}/><span>
            <small>Stacker crane</small><strong>{stackerStatus}</strong></span></div>
          <div className="context-end"><button type="button" className="button subdued" onClick={() => setSettings(!settings)}
            aria-expanded={settings} disabled={busy}><Settings2 size={15}/> <span>Conditions</span></button></div>
        </div>
        <div className="twin-toolbar hud-card">
          <div className="twin-title"><span className="status-light"/><strong>High-bay facility</strong><span className="twin-detail">Two racks · {state.capacity} cells</span></div>
          <div className="camera-actions">
            <select aria-label="Camera view" value={camera} disabled={map} onChange={(e) => setCamera(e.currentTarget.value as Camera)}>
              <option value="isometric">Isometric</option><option value="front">Front</option><option value="top">Top</option>
            </select>
            <button className="icon-button" aria-label="Reset camera" title="Reset camera" disabled={map}
              onClick={() => { setCamera('isometric'); setCameraVersion(cameraVersion+1) }}><RotateCcw size={15}/></button>
            <button className="button subdued map-button" aria-pressed={map} onClick={() => setMap(!map)}>{map ? '3D view' : '2D map'}</button>
            <button className="icon-button" aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
              title={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={() => {
                const request = fullscreen ? document.exitFullscreen?.() : document.getElementById('root')?.requestFullscreen?.()
                const unavailable = () => setMessage('Full-screen presentation is unavailable in this browser.')
                if (request) void request.catch(unavailable)
                else unavailable()
              }}>{fullscreen ? <Minimize size={16}/> : <Maximize size={16}/>}</button>
          </div>
          <label className="animation-toggle">
            <input type="checkbox" role="switch" checked={animations} onChange={(e) => {
              const enabled = e.currentTarget.checked
              setAnimations(enabled)
              if (!enabled) finishMovement.current?.()
            }}/>
            Animations
          </label>
        </div>
        <div className="scene-footer hud-card">
          <div className="legend"><span className="fast">Fast dwell</span><span className="medium">Medium</span>
            <span className="long">Long</span><span className={state.override ? "manual-slot" : "recommended"}>{state.override ? "Custom position" : "Recommended"}</span><span className="priority">Priority</span>
            <span className="restricted">Restricted</span></div>
          {animation && handlingPhase && <span className="motion-status" role="status">{handlingLabels[handlingPhase]}</span>}
          {picked && selectedCargo ? <StoredContainerDetails item={selectedCargo} slot={picked}
            vendor={data.receivers[selectedCargo.cargo.receiver]?.name ?? 'Unknown vendor'}
            clock={state.clock} close={() => setSelected(undefined)}/> :
            <span className="inspection" data-selected={Boolean(picked)}>
              {picked ? `${picked.id} · ${picked.blocked ? 'Restricted' : 'Available'}` : 'Select a cell to inspect'}
            </span>}
        </div>
      </div>
      <aside className="decision-pane hud-card" aria-label="AI decision">
        <button type="button" className="decision-toggle" aria-controls="decision-content" aria-expanded={detailsOpen}
          aria-label={detailsOpen ? 'Hide AI details' : 'Show AI details'} onClick={() => setDetailsOpen(!detailsOpen)}>
          <span><strong>{titles[state.step]}</strong>
            <small>{state.step === 'predicted' && state.decision
              ? `${state.decision.prediction.days.toFixed(1)} days · ${choice?.slot.id ?? 'Placement blocked'}`
              : current.id} · {vendor}</small></span>
          <ChevronDown size={16}/>
        </button>
        <div id="decision-content" className="decision-content" data-expanded={detailsOpen}>
          <section className="side-section cargo-section">
            <div className="section-heading"><Box size={16}/><h2>{state.step === 'arrived' || state.step === 'predicted' ? 'Incoming container' : 'Current container'}</h2></div>
            <strong className="cargo-id">{current.id}</strong>
            <span className="cargo-commodity">{data.commodities[current.commodity]}</span>
            <p>{data.ports[current.lane]} → {data.destinations[current.lane]}</p>
            {state.step !== 'predicted' && <p className="vendor-name">Vendor · <strong>{vendor}</strong></p>}
            <div className="cargo-specs"><span>{(current.kg/1000).toFixed(1)} t</span><span>{current.size} ft</span><span className="capitalize">{current.kind}</span>
              {state.step === 'placed' && current.priority > 0 && <span className="priority-chip">Priority {current.priority}</span>}</div>
            {state.step !== 'placed' && <label className="priority-field">Handling priority
              <select value={current.priority} disabled={busy} onChange={(e) => setPriority(Number(e.currentTarget.value))}>
                <option value={0}>Standard</option><option value={1}>Elevated</option><option value={2}>Urgent</option>
              </select>
            </label>}
            <details><summary>Arrival and handling</summary>
              <p>{formatDubai(state.floor.inventory.find((item) => item.cargo.id === current.id)?.arrived ?? state.clock)}</p>
              <p>{current.kind === 'reefer' ? 'Powered reefer slot required' : current.kind === 'hazard' ? 'Segregated hazardous cell required' : 'Standard dry handling'} · {current.customs ? 'Customs review' : 'Customs-ready'}</p>
              <p>Fictional vessel · {data.vessels[current.vessel]?.name}</p>
            </details>
          </section>
          {state.step === 'arrived' && <section className="side-section prediction-section">
            <div className="section-heading"><Sparkles size={17}/><h2>AI prediction</h2></div>
            <p>Select <strong>Next · Predict</strong> to estimate dwell and find a storage cell for this arrival.</p>
          </section>}
          {withPrediction && state.decision && <>
            <section className="side-section prediction-section">
              <div className="section-heading"><Sparkles size={17}/><h2>AI prediction</h2>
                <PredictionInputs prediction={state.decision.prediction} features={bundle.models.dwell.features}
                  data={data} vendor={vendor}/>
              </div>
              {state.step === 'predicted' && <p className="vendor-name">Vendor · <strong>{vendor}</strong></p>}
              <PredictionCard prediction={state.decision.prediction} previous={state.comparison}/>
            </section>
            <Factors prediction={state.decision.prediction}/>
            <section className="side-section placement-section">
              <div className="section-heading">
                <h2>{state.step === 'placed' ? 'Placement complete' : blocked ? 'No compatible slot' :
                  state.override ? 'Custom position' : 'Recommended slot'}</h2>
                <PlacementInputs decision={state.decision} cargo={current} choice={choice}/>
              </div>
              {choice && <>
                <p className={state.override ? "slot-label custom-position" : "slot-label"}>{slotLabel(choice.slot)}</p>
                <p>Est. retrieval {choice.retrieval.seconds.toFixed(0)} s · Placement {choice.placement.kwh.toFixed(2)} kWh</p>
                {state.override && recommended && choice.slot.id !== recommended.slot.id && <p>AI suggestion · {slotLabel(recommended.slot)}</p>}
              </>}
              {selectionError && <p className="position-error" role="status">{slotLabel(manualSlot!)} is unavailable. {selectionError}.</p>}
              {blocked && <>
                <p className="position-error" role="status">
                  {cells.size === state.capacity ? 'All cells are occupied.' :
                    `${state.capacity - cells.size} empty cells are unavailable for this container.`}
                </p>
                {Object.keys(emptyCellRestrictions).length > 0 && <ul className="cell-restrictions">
                  {Object.entries(emptyCellRestrictions).map(([reason, count]) =>
                    <li key={reason}>{reason} · {count} {count === 1 ? 'cell' : 'cells'}</li>)}
                </ul>}
                {compatiblePickup
                  ? <p>Pick up {compatiblePickup.cargo.id} from {compatiblePickup.slot} to free a compatible cell.
                    {compatiblePickup.ready > state.clock && ` Scheduled for ${formatDubai(compatiblePickup.ready)}.`}</p>
                  : <p>No compatible pickup is available. {hasNext ? 'Hold this container to continue with the next arrival.' :
                    'This is the last arrival.'}</p>}
                {compatiblePickup && hasNext && <div><button type="button" className="button subdued" disabled={busy}
                  onClick={() => advanceContainer(`${current.id} held outside the racks.`)}>Hold instead</button></div>}
              </>}
              {selectionError && recommended && <div><button type="button" className="button subdued" disabled={busy}
                onClick={() => commit({ ...state, override: undefined })}>Use AI slot</button></div>}
              {state.step === 'predicted' && <>
                <details onToggle={(e) => {
                  if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' })
                }}>
                  <summary>Override position</summary>
                  <div className="position-fields">
                    <label>Rack<select value={position.rack} disabled={busy} onChange={(e) => setPosition({ rack: e.currentTarget.value as Rack })}>
                      {[...new Set(state.cells.map((cell) => cell.rack))].map((rack) => <option key={rack}>{rack}</option>)}
                    </select></label>
                    <label>Row<select value={position.level} disabled={busy} onChange={(e) => setPosition({ level: Number(e.currentTarget.value) })}>
                      {[...new Set(state.cells.filter((cell) => cell.rack === position.rack).map((cell) => cell.level))]
                        .map((row) => <option key={row}>{row}</option>)}
                    </select></label>
                    <label>Column<select value={position.bay} disabled={busy} onChange={(e) => setPosition({ bay: Number(e.currentTarget.value) })}>
                      {state.cells.filter((cell) => cell.rack === position.rack && cell.level === position.level)
                        .map((cell) => <option key={cell.id} value={cell.bay}>{cell.bay}</option>)}
                    </select></label>
                  </div>
                  {state.override && !selectionError && <button type="button" className="button subdued" disabled={busy}
                    onClick={() => commit({ ...state, override: undefined })}>Use AI slot</button>}
                </details>
              </>}
            </section>
          </>}
          {state.notice && <p className="inline-notice" role="status">{state.notice}</p>}
        </div>
      </aside>
      {settings && <section className="condition-drawer hud-card" aria-label="Operating conditions">
        <div className="section-heading"><Settings2 size={17}/><h2>Operating conditions</h2>
          <button className="icon-button" onClick={() => setSettings(false)} aria-label="Close conditions"><ChevronDown size={18}/></button></div>
        {([['occupancy','Occupancy signal'],['congestion','Congestion'],['truck','Truck pickup capacity'],['vessel','Vessel pressure']] as const).map(([key,name]) =>
          <label key={key}>{name}<input type="number" min="0" max="1" step=".05" defaultValue={state.operation[key]} key={state.operation[key]}
            onBlur={(e) => { const value = e.currentTarget.valueAsNumber; if (Number.isFinite(value) && value !== state.operation[key])
              context({ ...state.operation, [key]: Math.max(0,Math.min(1,value)) }, dubaiDate(state.clock)) }} disabled={busy}/></label>)}
        <label>Crane access<select value={state.operation.cranes} disabled={busy} onChange={(e) =>
          context({ ...state.operation, cranes: Number(e.currentTarget.value) }, dubaiDate(state.clock))}>
          <option value={2}>Both racks</option><option value={1}>One rack</option><option value={0}>Offline</option>
        </select></label>
        <h3>Illustrative cost assumptions</h3>
        {([['electricity','Electricity · AED/kWh'],['equipment','Equipment · AED/km'],['time','Operations · AED/h'],
          ['emissions','Emissions · kg CO₂e/kWh'],['usd','USD per AED']] as const).map(([key,name]) => <label key={key}>{name}
          <input type="number" min="0" step=".01" defaultValue={state.rates[key]} key={state.rates[key]} disabled={busy}
            onBlur={(e) => {const value = e.currentTarget.valueAsNumber; if (value >= 0 && value !== state.rates[key]) changeRates(key,value)}}/></label>)}
        {due && <button className="button" disabled={busy} onClick={() => collect(due)}>Dispatch due pickup</button>}
      </section>}
      <div className="demo-dock">
        {message && <p className="inline-alert hud-card" role="alert"><CircleHelp size={15}/>{message}</p>}
        <Impact state={state}/>
        <div className="action-bar hud-card">
          <button type="button" className="button subdued new-session" title="New session" disabled={busy} onClick={() => {
            reset(initialize(data, bundle)); setSelected(undefined); setMessage('')
          }}><RotateCcw size={15}/> New session</button>
          <div className="step-actions">
            <button type="button" className="button" disabled={busy || !history.length} onClick={() => {
              previous(); setMessage('')
            }}><ArrowLeft size={15}/> Previous</button>
            <div className="step-status" aria-live="polite"><strong>Step {steps[state.step]} / 3</strong><small>{busy ? 'Operation in progress' : titles[state.step]}</small></div>
            <button type="button" className="button primary" disabled={busy ||
              (blocked ? !compatiblePickup && !hasNext : state.step === 'predicted' && !choice || state.step === 'placed' && !hasNext)}
              onClick={next}>{label}<ArrowRight size={15}/></button>
          </div>
        </div>
      </div>
    </div>
  </div>
}
