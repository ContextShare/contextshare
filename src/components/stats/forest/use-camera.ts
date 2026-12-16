import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { card, clampCamera, fit, scaleAt, type Camera, type Model, type Point } from './model';

const zero = {x: 0, y: 0};
const distance = (a: Point, b: Point) => Math.max(1, Math.hypot(a.x-b.x, a.y-b.y));
const between = (a: Point, b: Point) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

export function useCamera(model: Model, target: {id: string} | null, selected?: string) {
  const screen = useRef<HTMLDivElement>(null);
  const [size,setSize] = useState({width: 1060, height: 490});
  const [view, setView] = useState<Camera | 'fit'>();
  const [moving,setMoving] = useState(false);
  const pointers = useRef(new Map<number,Point>());
  const tap = useRef<Point>();
  const camera = useMemo(() => typeof view === 'object' ? clampCamera(view,model) : fit(model,size,view !== 'fit'),
    [model,view,size]);
  const minimum = fit(model,size).zoom;
  const latest = useRef(camera);
  latest.current = camera;
  const change = useCallback((camera: Camera) => {
    const safe = clampCamera(camera,model);
    latest.current = safe;
    setView(safe);
  }, [model]);
  const zoom = useCallback((factor: number, at = zero) => {
    change(scaleAt(latest.current, factor, at, minimum));
  },[change,minimum]);
  function pan(x: number,y: number) {
    const view = latest.current;
    change({...view,x:view.x-x/view.zoom,y:view.y-y/view.zoom});
  }

  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    function measure() {
      if (element?.clientWidth && element.clientHeight) setSize({width: element.clientWidth, height: element.clientHeight});
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey) || !element) return;
      const rect = element.getBoundingClientRect();
      event.preventDefault();
      const motion = event.deltaY * (event.deltaMode === 1 ? 18 : 1);
      zoom(Math.exp(-Math.max(-1, Math.min(1,motion*.0035))),
        {x:event.clientX - rect.left-rect.width/2, y:event.clientY-rect.top-rect.height/2});
    }
    element.addEventListener('wheel',wheel,{passive:false});
    return () => element.removeEventListener('wheel',wheel);
  },[zoom]);

  // Search and list navigation can focus a node outside the current view.
  // Preserve manual exploration if the same task survives a data refresh.
  const marker = useRef<typeof target>(null);
  const cardZoom = Math.min(2,(size.width-16)/card.width,(size.height-16)/card.height);
  useEffect(() => {
    if (target && target !== marker.current) {
      const node = model.byId.get(target.id);
      if (node) change({x:node.x,y:node.y,zoom:Math.min(cardZoom,Math.max(1,latest.current.zoom))});
    }
    marker.current = target;
  }, [model, target, change, cardZoom]);

  // Opening the inspector can narrow the canvas. Keep a selected task
  // visible as the pane opens, when a task moves or when switching views.
  // A subsequent manual pan must still be able to move away from it.
  useEffect(() => {
    const node = selected && model.byId.get(selected);
    if (!node) return;
    const {x,y,zoom} = latest.current;
    if ((2*Math.abs(node.x-x)+card.width)*zoom > size.width ||
        (2*Math.abs(node.y-y)+card.height)*zoom > size.height || zoom < .78 || zoom > cardZoom) {
      change({x:node.x, y:node.y, zoom:Math.min(cardZoom,Math.max(.95,zoom))});
    }
  },[selected,model,change,size.width,size.height,cardZoom]);

  function begin(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || pointers.current.size >= 2) return;
    // A phone can retarget a near miss to a button. Track the gesture even
    // there, keeping capture on the button so a stationary tap still clicks.
    const marker = (e.target as Element).closest('button');
    (marker ?? e.currentTarget).setPointerCapture(e.pointerId);
    tap.current = pointers.current.size ? undefined : {x:e.clientX, y:e.clientY};
    pointers.current.set(e.pointerId,{x:e.clientX, y:e.clientY});
    if (pointers.current.size > 1) setMoving(true);
  }
  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const old = pointers.current.get(e.pointerId);
    if (!old) return;
    const next = {x:e.clientX, y:e.clientY};
    if (tap.current) {
      if (distance(tap.current,next) <= 5) return;
      tap.current = undefined;
      setMoving(true);
    }
    pointers.current.set(e.pointerId, next);
    const other = [...pointers.current.values()].find(point => point !== next);
    if (!other) return pan(next.x-old.x,next.y-old.y);
    const rect = e.currentTarget.getBoundingClientRect();
    const anchor = between(old,other);
    zoom(distance(next,other)/distance(old,other),
      {x:anchor.x-rect.left-rect.width/2,y:anchor.y-rect.top-rect.height/2});
    pan((next.x-old.x)/2,(next.y-old.y)/2);
  }
  function finish(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.type==='pointercancel') tap.current = undefined;
    pointers.current.delete(e.pointerId);
    if (!pointers.current.size) setMoving(false);
  }
  function guardClick(event: ReactMouseEvent<HTMLDivElement>) {
    // Browsers may synthesize a click after a pan or pinch. Keyboard
    // activation (detail 0) always works, including after a drag.
    if (event.detail && !tap.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  return {
    screen, camera, size, moving, zoom, minimum, pan, change, reset: () => setView('fit'),
    isTap: () => !!tap.current && pointers.current.size === 0,
    gestures:{onClickCapture:guardClick,onPointerDown:begin,onPointerMove:move,onPointerUp:finish,onPointerCancel:finish,onLostPointerCapture:finish},
  };
}
