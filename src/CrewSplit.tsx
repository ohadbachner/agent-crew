import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const preference = "crew.chatWidth";
function savedWidth() {
  try {
    const ratio = Number(localStorage.getItem(preference));
    if (ratio > 0 && ratio < 1) return ratio;
  } catch { /* Still allow resizing without storage. */ }
}

export function chatWidth(width: number, ratio?: number) {
  const min = 288;
  const max = Math.max(min, Math.min(width - 400, Math.floor(width * .62)));
  const desired = ratio === undefined ? Math.min(380, width * .30) : width * ratio;
  return { min, max, value: Math.min(max, Math.max(min, Math.round(desired))) };
}

// Only the internal grid resizes. Leave the compact work/chat switch intact.
export function CrewSplit({open, compact, children:[board, thread]}: {
  open:boolean; compact:boolean; children:[ReactNode, ReactNode];
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  const [ratio, resize] = useState(savedWidth);
  useLayoutEffect(() => {
    const el = grid.current!;
    const observer = new ResizeObserver(() => measure(el.clientWidth));
    observer.observe(el);
    measure(el.clientWidth);
    return () => observer.disconnect();
  }, []);
  const {min,max,value} = chatWidth(width, ratio);
  function setWidth(px?:number) {
    if (!width) return;
    const next = px === undefined ? undefined : chatWidth(width, px / width).value / width;
    resize(next);
    try {
      if (next === undefined) localStorage.removeItem(preference);
      else localStorage.setItem(preference, String(next));
    } catch { /* The current split still works. */ }
  }
  return <div className="rm-columns" data-chat={open} ref={grid}
    style={width ? {"--chat-width":value+"px"} as CSSProperties : undefined}>
    {board}
    {open && !compact && <div role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label="Resize work and chat" aria-controls="room-chat" className="rm-divider"
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} aria-valuetext={value+" pixels for chat"}
      title="Drag or use arrow keys to resize. Double-click to reset."
      onDoubleClick={()=>setWidth()}
      onKeyDown={e=>{
        const by = e.shiftKey ? 60 : 16;
        const px = new Map([["ArrowLeft",value+by],["ArrowRight",value-by],["Home",min],["End",max]]);
        if (!px.has(e.key) && e.key!=="Enter") return;
        e.preventDefault();
        setWidth(px.get(e.key));
      }}
      onPointerDown={e=>{ if (e.button===0) e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e=>{
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        setWidth(grid.current!.getBoundingClientRect().right - e.clientX - e.currentTarget.offsetWidth/2);
      }}><span/></div>}
    {thread}
  </div>;
}
