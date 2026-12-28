import React, { useEffect, useRef, useState } from 'react';
import { Eraser, PenLine, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { api } from '../../services/api';
import { useArchiveStore } from '../../stores/archiveStore';

interface Stroke {
  color: string;
  width: number;
  dashed: boolean;
  eraser?: boolean;
  points: Array<[number, number]>;
}

interface CanvasDoodleLayerProps {
  bookId: string;
  locationKey: string;
  active: boolean;
  onClose: () => void;
}

const COLORS = ['#C69A63', '#E0BC88', '#D97757', '#7A9EC2', '#8AA37B', '#E6E0D6'];

export const CanvasDoodleLayer: React.FC<CanvasDoodleLayerProps> = ({ bookId, locationKey, active, onClose }) => {
  const { notify } = useArchiveStore();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState('#C69A63');
  const [width, setWidth] = useState(3);
  const [dashed, setDashed] = useState(false);
  const [eraser, setEraser] = useState(false);
  const drawingRef = useRef<Stroke | null>(null);

  const redraw = (list: Stroke[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (const s of list) {
      if (s.points.length < 2) continue;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.width;
      if (s.eraser) {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = s.color;
      }
      ctx.setLineDash(s.dashed ? [s.width * 2.5, s.width * 2] : []);
      ctx.beginPath();
      ctx.moveTo(s.points[0][0], s.points[0][1]);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i][0], s.points[i][1]);
      }
      ctx.stroke();
      ctx.restore();
    }
  };

  // Load saved strokes for book + locationKey
  useEffect(() => {
    let cancelled = false;
    api
      .getDrawing(bookId, locationKey)
      .then((res) => {
        if (cancelled) return;
        const loaded = res?.strokes_json ? (JSON.parse(res.strokes_json) as Stroke[]) : [];
        setStrokes(loaded);
        redraw(loaded);
      })
      .catch(() => setStrokes([]));
    return () => {
      cancelled = true;
    };
  }, [bookId, locationKey]);

  // Resize canvas to parent container
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.parentElement) return;
    const syncSize = () => {
      requestAnimationFrame(() => {
        const parent = canvas.parentElement;
        if (!parent) return;
        const w = parent.clientWidth || 800;
        const h = parent.clientHeight || 900;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          redraw(strokes);
        }
      });
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas.parentElement);
    return () => ro.disconnect();
  }, [strokes]);

  const toCoords = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toCoords(e);
    drawingRef.current = { color, width: eraser ? width * 3 : width, dashed: eraser ? false : dashed, eraser, points: [pt] };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active || !drawingRef.current) return;
    drawingRef.current.points.push(toCoords(e));
    redraw([...strokes, drawingRef.current]);
  };

  const onPointerUp = () => {
    if (!active || !drawingRef.current) return;
    const finished = drawingRef.current;
    drawingRef.current = null;
    if (finished.points.length >= 2) {
      const next = [...strokes, finished];
      setStrokes(next);
      redraw(next);
    }
  };

  const handleSave = async () => {
    const canvas = canvasRef.current;
    await api.saveDrawing({
      bookId,
      locationKey,
      strokesJson: JSON.stringify(strokes),
      width: canvas?.width || 800,
      height: canvas?.height || 900,
    });
    notify('success', '当前页涂鸦已保存');
  };

  const handleClear = async () => {
    setStrokes([]);
    redraw([]);
    await api.deleteDrawing(bookId, locationKey).catch(() => undefined);
    notify('info', '已清除当前页涂鸦');
  };

  const handleUndo = () => {
    const next = strokes.slice(0, -1);
    setStrokes(next);
    redraw(next);
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={`absolute inset-0 z-20 ${active ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'}`}
      />

      {active && (
        <div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 px-3 py-2 bg-[#181717]/95 border border-[var(--gold-primary)]/45 shadow-2xl">
          <PenLine className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
          <div className="flex items-center gap-1">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setEraser(false);
                  setColor(c);
                }}
                style={{ backgroundColor: c }}
                className={`w-4 h-4 rounded-full border cursor-pointer ${
                  !eraser && color === c ? 'border-white scale-110' : 'border-transparent'
                }`}
              />
            ))}
          </div>

          <input
            type="range"
            min={1}
            max={12}
            value={width}
            onChange={(e) => setWidth(Number(e.target.value))}
            title={`画笔粗细 ${width}px`}
            className="w-16 accent-[var(--gold-primary)]"
          />

          <button
            type="button"
            onClick={() => setDashed((d) => !d)}
            className={`px-2 py-1 text-[11px] border cursor-pointer ${
              dashed ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            {dashed ? '虚线' : '实线'}
          </button>

          <button
            type="button"
            onClick={() => setEraser((v) => !v)}
            title="橡皮擦"
            className={`p-1.5 border cursor-pointer ${
              eraser ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>

          <button type="button" onClick={handleUndo} title="撤销一笔" className="p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={handleClear} title="清除当前页" className="p-1.5 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[var(--gold-primary)] text-[#0B0B0C] text-xs font-medium cursor-pointer"
          >
            <Save className="w-3 h-3" />
            保存
          </button>
          <button type="button" onClick={onClose} title="退出涂鸦" className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </>
  );
};
