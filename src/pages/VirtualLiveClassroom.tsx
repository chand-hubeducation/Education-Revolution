import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAdminOrManagerRole } from '../services/authService';
import {
  createLiveClassApi,
  deleteLiveClassApi,
  fetchLiveAttendanceApi,
  fetchLiveClassesApi,
  fetchLiveKitToken,
  fetchLiveMessagesApi,
  fetchWhiteboardApi,
  postLiveMessageApi,
  recordLiveAttendanceApi,
  saveWhiteboardApi,
  updateLiveClassApi,
} from '../services/apiService';
import {
  LiveClassAttendanceRecord,
  LiveClassMessageRecord,
  LiveClassSessionRecord,
  WhiteboardPageData,
  WhiteboardStroke,
} from '../types';

type StemMode = 'biology' | 'atomic' | 'math' | 'newton' | 'lab';
type BioModule = 'cell' | 'circulatory' | 'respiratory' | 'digestive';
type BoardStyle = 'white' | 'graph' | 'lined' | 'black';
type DrawTool = 'pointer' | 'pen' | 'highlighter' | 'line' | 'rect' | 'circle' | 'text' | 'eraser';

function createBlankPage(index: number, background: BoardStyle = 'white'): WhiteboardPageData {
  return {
    pageId: `page-${Date.now()}-${index}`,
    title: `Page ${index + 1}`,
    background,
    strokes: [],
  };
}

function renderStrokeOnCtx(ctx: CanvasRenderingContext2D, stroke: WhiteboardStroke) {
  const pts = stroke.points || [];
  if (pts.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(12, stroke.width * 3);
  } else if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(12, stroke.width * 3);
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
  }

  if (stroke.tool === 'text' && stroke.text) {
    ctx.font = `600 ${Math.max(14, stroke.width * 4)}px sans-serif`;
    ctx.fillText(stroke.text, pts[0].x, pts[0].y);
    ctx.restore();
    return;
  }

  if (stroke.tool === 'line' && pts.length >= 2) {
    const start = pts[0];
    const end = pts[pts.length - 1];
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const start = pts[0];
    const end = pts[pts.length - 1];
    ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    ctx.restore();
    return;
  }

  if (stroke.tool === 'circle' && pts.length >= 2) {
    const start = pts[0];
    const end = pts[pts.length - 1];
    const radius = Math.hypot(end.x - start.x, end.y - start.y);
    ctx.beginPath();
    ctx.arc(start.x, start.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
  }
  ctx.stroke();
  ctx.restore();
}

export const VirtualLiveClassroom: React.FC = () => {
  const { navigate, currentUser, integrationStatus, authCapabilities, showToast } = useApp();
  const isStaff =
    currentUser?.role === 'teacher' ||
    isAdminOrManagerRole(currentUser?.role);

  const [livekitRoomState, setLivekitRoomState] = useState<'idle' | 'connecting' | 'connected'>('idle');
  const [livekitRoleLabel, setLivekitRoleLabel] = useState<string | null>(null);
  const isLivekitReady = Boolean(integrationStatus?.livekitConfigured || authCapabilities?.livekitEnabled);

  // Sessions & Attendance
  const [sessions, setSessions] = useState<LiveClassSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('lc-bio-sobhan-1');
  const [attendanceList, setAttendanceList] = useState<LiveClassAttendanceRecord[]>([]);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [showRosterModal, setShowRosterModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubject, setNewSubject] = useState('Biology');
  const [newClassLevel, setNewClassLevel] = useState('Class 12');
  const [newBatchId, setNewBatchId] = useState('Class 12 Bio-A');
  const [newMode, setNewMode] = useState<'livekit' | 'external' | 'whiteboard_only'>('livekit');
  const [newMeetingUrl, setNewMeetingUrl] = useState('');
  const [savingSession, setSavingSession] = useState(false);

  // Meeting controls
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  // STEM Studio Mode
  const [stemMode, setStemMode] = useState<StemMode>('biology');
  const [bioMod, setBioMod] = useState<BioModule>('cell');
  const [bioRotate, setBioRotate] = useState(0);
  const [atomicModel, setAtomicModel] = useState<'bohr' | 'rutherford'>('bohr');
  const [bondMol, setBondMol] = useState<'h2o' | 'co2'>('h2o');
  const [mathFormula, setMathFormula] = useState('y = 2·sin(x) + cos(2x)');
  const [forceN, setForceN] = useState(24);
  const [massKg, setMassKg] = useState(6);

  // Multi-Page Vector Whiteboard
  const [pages, setPages] = useState<WhiteboardPageData[]>([createBlankPage(0, 'white')]);
  const [currentPageIdx, setCurrentPageIdx] = useState(0);
  const [redoByPage, setRedoByPage] = useState<Record<string, WhiteboardStroke[]>>({});
  const [drawTool, setDrawTool] = useState<DrawTool>('pen');
  const [inkColor, setInkColor] = useState('#1D4ED8');
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [savingBoard, setSavingBoard] = useState(false);
  const [lastBoardSync, setLastBoardSync] = useState<string | null>(null);
  const [textDraftPos, setTextDraftPos] = useState<{ x: number; y: number } | null>(null);
  const [textDraftValue, setTextDraftValue] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draftStrokeRef = useRef<WhiteboardStroke | null>(null);

  // DB Chat
  const [chatMessages, setChatMessages] = useState<LiveClassMessageRecord[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);

  const activeSession = useMemo(
    () => sessions.find((s) => s.sessionId === activeSessionId) || sessions[0] || null,
    [sessions, activeSessionId]
  );

  const activePage = pages[currentPageIdx] || pages[0] || createBlankPage(0);
  const boardStyle: BoardStyle = activePage?.background || 'white';

  // Load all live classes
  const loadSessions = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await fetchLiveClassesApi();
      setSessions(res.sessions);
      if (res.sessions.length > 0) {
        setActiveSessionId((prev) =>
          res.sessions.some((s) => s.sessionId === prev) ? prev : res.sessions[0].sessionId
        );
      }
    } catch {
      // keep silent if session loading retries
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Timer tick for live classes
  useEffect(() => {
    const id = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load whiteboard, chat & record participant attendance for selected session
  const loadSessionWorkspace = useCallback(async () => {
    if (!currentUser || !activeSessionId) return;
    try {
      const [wbRes, msgRes] = await Promise.all([
        fetchWhiteboardApi(activeSessionId),
        fetchLiveMessagesApi(activeSessionId),
      ]);
      if (wbRes.whiteboard?.pages?.length) {
        setPages(wbRes.whiteboard.pages);
        setCurrentPageIdx(
          Math.max(0, Math.min(wbRes.whiteboard.pages.length - 1, wbRes.whiteboard.currentPage || 0))
        );
        setLastBoardSync(wbRes.whiteboard.updatedAt || null);
      } else {
        setPages([createBlankPage(0, 'white')]);
        setCurrentPageIdx(0);
      }
      setChatMessages(msgRes.messages || []);
      await recordLiveAttendanceApi(activeSessionId, 'Present');
      if (isStaff) {
        const attRes = await fetchLiveAttendanceApi(activeSessionId);
        setAttendanceList(attRes.attendance || []);
      }
    } catch {
      // keep defaults if transient
    }
  }, [currentUser?.uid, activeSessionId, isStaff]);

  useEffect(() => {
    void loadSessionWorkspace();
  }, [loadSessionWorkspace]);

  // Poll chat and non-staff whiteboard updates gently every 8s
  useEffect(() => {
    if (!currentUser || !activeSessionId) return;
    const timer = window.setInterval(async () => {
      try {
        const msgRes = await fetchLiveMessagesApi(activeSessionId);
        setChatMessages(msgRes.messages || []);
        if (!isStaff && !draftStrokeRef.current) {
          const wbRes = await fetchWhiteboardApi(activeSessionId);
          if (wbRes.whiteboard?.pages?.length && wbRes.whiteboard.updatedAt !== lastBoardSync) {
            setPages(wbRes.whiteboard.pages);
            setCurrentPageIdx(
              Math.max(0, Math.min(wbRes.whiteboard.pages.length - 1, wbRes.whiteboard.currentPage || 0))
            );
            setLastBoardSync(wbRes.whiteboard.updatedAt);
          }
        }
      } catch {
        // ignore polling blip
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [currentUser?.uid, activeSessionId, isStaff, lastBoardSync]);

  // Redraw vector strokes onto canvas whenever active page or active draft changes
  const redrawCanvas = useCallback(
    (extraDraft?: WhiteboardStroke | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const stroke of activePage?.strokes || []) {
        renderStrokeOnCtx(ctx, stroke);
      }
      if (extraDraft) {
        renderStrokeOnCtx(ctx, extraDraft);
      }
    },
    [activePage]
  );

  useEffect(() => {
    redrawCanvas(draftStrokeRef.current);
  }, [redrawCanvas]);

  const formatTimer = (sec: number) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * canvas.width * 10) / 10,
      y: Math.round(((e.clientY - rect.top) / rect.height) * canvas.height * 10) / 10,
    };
  };

  const commitStroke = (stroke: WhiteboardStroke) => {
    const pId = activePage.pageId;
    setPages((prev) =>
      prev.map((pg, idx) =>
        idx === currentPageIdx ? { ...pg, strokes: [...pg.strokes, stroke] } : pg
      )
    );
    setRedoByPage((prev) => ({ ...prev, [pId]: [] }));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawTool === 'pointer') return;
    const pt = getCanvasPoint(e);
    if (drawTool === 'text') {
      setTextDraftPos(pt);
      setTextDraftValue('');
      return;
    }
    const newStroke: WhiteboardStroke = {
      id: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tool: drawTool,
      color: boardStyle === 'black' && inkColor === '#0F294A' ? '#FFFFFF' : inkColor,
      width: strokeWidth,
      points: [pt],
    };
    draftStrokeRef.current = newStroke;
    redrawCanvas(newStroke);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draftStrokeRef.current) return;
    const pt = getCanvasPoint(e);
    if (
      draftStrokeRef.current.tool === 'line' ||
      draftStrokeRef.current.tool === 'rect' ||
      draftStrokeRef.current.tool === 'circle'
    ) {
      draftStrokeRef.current = {
        ...draftStrokeRef.current,
        points: [draftStrokeRef.current.points[0], pt],
      };
    } else {
      draftStrokeRef.current = {
        ...draftStrokeRef.current,
        points: [...draftStrokeRef.current.points, pt],
      };
    }
    redrawCanvas(draftStrokeRef.current);
  };

  const handlePointerUp = () => {
    if (!draftStrokeRef.current) return;
    const finalized = draftStrokeRef.current;
    draftStrokeRef.current = null;
    commitStroke(finalized);
  };

  const handlePlaceTextAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textDraftPos || !textDraftValue.trim()) {
      setTextDraftPos(null);
      return;
    }
    commitStroke({
      id: `stk-${Date.now()}`,
      tool: 'text',
      color: boardStyle === 'black' && inkColor === '#0F294A' ? '#FFFFFF' : inkColor,
      width: strokeWidth,
      points: [textDraftPos],
      text: textDraftValue.trim().slice(0, 120),
    });
    setTextDraftPos(null);
    setTextDraftValue('');
  };

  const handleUndo = () => {
    if (!activePage || activePage.strokes.length === 0) return;
    const last = activePage.strokes[activePage.strokes.length - 1];
    const pId = activePage.pageId;
    setPages((prev) =>
      prev.map((pg, idx) =>
        idx === currentPageIdx ? { ...pg, strokes: pg.strokes.slice(0, -1) } : pg
      )
    );
    setRedoByPage((prev) => ({
      ...prev,
      [pId]: [...(prev[pId] || []), last],
    }));
  };

  const handleRedo = () => {
    const pId = activePage.pageId;
    const stack = redoByPage[pId] || [];
    if (stack.length === 0) return;
    const restored = stack[stack.length - 1];
    setRedoByPage((prev) => ({ ...prev, [pId]: stack.slice(0, -1) }));
    setPages((prev) =>
      prev.map((pg, idx) =>
        idx === currentPageIdx ? { ...pg, strokes: [...pg.strokes, restored] } : pg
      )
    );
  };

  const handleAddPage = () => {
    const nextIdx = pages.length;
    setPages((prev) => [...prev, createBlankPage(nextIdx, boardStyle)]);
    setCurrentPageIdx(nextIdx);
  };

  const handleDuplicatePage = () => {
    const copy: WhiteboardPageData = {
      ...activePage,
      pageId: `page-${Date.now()}`,
      title: `${activePage.title} (Copy)`,
      strokes: activePage.strokes.map((s) => ({ ...s, points: [...s.points] })),
    };
    const nextPages = [...pages];
    nextPages.splice(currentPageIdx + 1, 0, copy);
    setPages(nextPages);
    setCurrentPageIdx(currentPageIdx + 1);
  };

  const handleDeleteCurrentPage = () => {
    if (pages.length <= 1) {
      setPages([createBlankPage(0, boardStyle)]);
      setCurrentPageIdx(0);
      return;
    }
    const next = pages.filter((_, idx) => idx !== currentPageIdx);
    setPages(next);
    setCurrentPageIdx(Math.max(0, currentPageIdx - 1));
  };

  const handleClearCurrentPage = () => {
    setPages((prev) =>
      prev.map((pg, idx) => (idx === currentPageIdx ? { ...pg, strokes: [] } : pg))
    );
    showToast(`Cleared ink on ${activePage.title}.`);
  };

  const handleSetBoardBackground = (bg: BoardStyle) => {
    setPages((prev) =>
      prev.map((pg, idx) => (idx === currentPageIdx ? { ...pg, background: bg } : pg))
    );
  };

  const handleSaveWhiteboard = async () => {
    if (!isStaff || !activeSessionId) return;
    setSavingBoard(true);
    try {
      const snap = canvasRef.current ? canvasRef.current.toDataURL('image/png') : null;
      const res = await saveWhiteboardApi(activeSessionId, {
        pages,
        currentPage: currentPageIdx,
        snapshotDataUrl: snap && snap.length < 1_400_000 ? snap : null,
      });
      setLastBoardSync(res.whiteboard.updatedAt);
      showToast(`Saved ${pages.length}-page whiteboard to session archive.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save whiteboard.');
    } finally {
      setSavingBoard(false);
    }
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = boardStyle === 'black' ? '#0B162C' : '#FFFFFF';
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.drawImage(canvas, 0, 0);
    const link = document.createElement('a');
    link.href = exportCanvas.toDataURL('image/png');
    link.download = `ERI-${activeSession?.subject || 'Whiteboard'}-${activePage.title.replace(/\s+/g, '_')}.png`;
    link.click();
    showToast(`Exported ${activePage.title} as PNG.`);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !currentUser || !activeSessionId) return;
    const text = chatInput.trim();
    setChatInput('');
    setSendingChat(true);
    try {
      const res = await postLiveMessageApi(activeSessionId, { body: text, messageType: 'chat' });
      setChatMessages((prev) => [...prev, res.message]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to post message.');
    } finally {
      setSendingChat(false);
    }
  };

  const handleRaiseHand = async () => {
    const next = !handRaised;
    setHandRaised(next);
    if (next && activeSessionId) {
      try {
        const res = await postLiveMessageApi(activeSessionId, {
          messageType: 'hand_raise',
          body: `${currentUser?.displayName || 'Student'} raised a hand for live doubt clearance.`,
        });
        setChatMessages((prev) => [...prev, res.message]);
        showToast('Hand raised & notified faculty in live chat.');
      } catch {
        showToast('Hand raised.');
      }
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      showToast('Enter a live class session title.');
      return;
    }
    setSavingSession(true);
    try {
      const res = await createLiveClassApi({
        title: newTitle.trim(),
        subject: newSubject,
        classLevel: newClassLevel,
        batchId: newBatchId.trim() || 'all',
        mode: newMode,
        meetingUrl: newMode === 'external' ? newMeetingUrl.trim() : '',
        status: 'live',
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveSessionId(res.session.sessionId);
      setNewTitle('');
      setNewMeetingUrl('');
      setShowScheduleModal(false);
      showToast(`Started live class "${res.session.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create session.');
    } finally {
      setSavingSession(false);
    }
  };

  const handleToggleSessionStatus = async (status: 'scheduled' | 'live' | 'ended') => {
    if (!activeSession || !isStaff) return;
    try {
      const res = await updateLiveClassApi(activeSession.sessionId, { status });
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === res.session.sessionId ? res.session : s))
      );
      showToast(`Session marked ${status.toUpperCase()}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update session.');
    }
  };

  const accel = (forceN / massKg).toFixed(2);

  const boardBgStyle: React.CSSProperties =
    boardStyle === 'graph'
      ? {
          backgroundImage:
            'linear-gradient(to right, rgba(29,78,216,0.09) 1px, transparent 1px), linear-gradient(to bottom, rgba(29,78,216,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }
      : boardStyle === 'lined'
      ? {
          backgroundImage: 'linear-gradient(to bottom, rgba(15,41,74,0.12) 1px, transparent 1px)',
          backgroundSize: '100% 24px',
        }
      : {};

  return (
    <div className="min-h-screen bg-dark-background text-dark-on-background flex flex-col">
      {/* Studio Header */}
      <header className="bg-light-primary text-light-on-primary px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 border-b border-light-on-primary/15">
        <div className="flex items-center gap-3 min-w-0">
          <SafeImage
            src={IMAGES.logo}
            alt="ERI Logo"
            className="w-9 h-9 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
            fallbackText="ERI"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-sm sm:text-base truncate">
                {activeSession ? activeSession.title : 'Virtual Live Classroom Studio'}
              </h1>
              <span
                className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold ${
                  activeSession?.status === 'live'
                    ? 'bg-light-error text-light-on-error'
                    : 'bg-light-on-primary/20 text-light-on-primary'
                }`}
              >
                {activeSession?.status === 'live' ? `LIVE ${formatTimer(elapsedSec)}` : (activeSession?.status || 'READY').toUpperCase()}
              </span>
              <span className="px-2 py-0.5 rounded bg-light-on-primary/15 font-mono text-[10px]">
                {livekitRoomState === 'connected'
                  ? `LiveKit (${livekitRoleLabel || 'Ready'})`
                  : isLivekitReady
                  ? 'LiveKit WebRTC Ready'
                  : 'Whiteboard & Chat Synced'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <select
                value={activeSessionId}
                onChange={(e) => setActiveSessionId(e.target.value)}
                aria-label="Select Live Classroom Session"
                className="h-7 px-2 rounded bg-light-on-primary/15 text-light-on-primary text-[11px] font-semibold border border-light-on-primary/25 max-w-[260px]"
              >
                {sessions.length === 0 ? (
                  <option value="lc-bio-sobhan-1">Default Live Classroom</option>
                ) : (
                  sessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId} className="text-light-primary bg-white">
                      [{s.status.toUpperCase()}] {s.subject} • {s.title}
                    </option>
                  ))
                )}
              </select>
              {activeSession && (
                <span className="text-[11px] text-light-primary-container/90 truncate">
                  {activeSession.teacherName} • {activeSession.batchId}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isStaff && (
            <>
              <button
                type="button"
                onClick={() => setShowScheduleModal(true)}
                className="px-2.5 py-1.5 rounded-lg bg-light-secondary text-light-on-secondary text-xs font-label font-semibold cursor-pointer inline-flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">add_circle</span>
                <span>New Session</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (activeSessionId) {
                    try {
                      const res = await fetchLiveAttendanceApi(activeSessionId);
                      setAttendanceList(res.attendance || []);
                    } catch {
                      // ignore
                    }
                  }
                  setShowRosterModal(true);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-light-on-primary/15 hover:bg-light-on-primary/25 text-xs font-label font-semibold cursor-pointer inline-flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">groups</span>
                <span>Roster ({attendanceList.length})</span>
              </button>
            </>
          )}

          {activeSession?.mode === 'external' && activeSession.meetingUrl && (
            <a
              href={activeSession.meetingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-success text-on-success text-xs font-label font-semibold inline-flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-sm">open_in_new</span>
              <span>Join Video Link</span>
            </a>
          )}

          <button
            type="button"
            disabled={livekitRoomState === 'connecting'}
            onClick={async () => {
              setLivekitRoomState('connecting');
              try {
                const room = activeSession?.roomName || 'eri-live-classroom';
                const res = await fetchLiveKitToken(room);
                setLivekitRoomState('connected');
                setLivekitRoleLabel(res.canPublish ? 'Host Publish' : 'Student View');
                if (activeSessionId) {
                  await recordLiveAttendanceApi(activeSessionId, 'Present');
                }
                showToast(`LiveKit room token issued for ${res.roomName} (${res.canPublish ? 'Host' : 'Viewer'}).`);
              } catch (err) {
                setLivekitRoomState('idle');
                showToast(err instanceof Error ? err.message : 'LiveKit WebRTC credentials not configured.');
              }
            }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-label font-semibold flex items-center gap-1 cursor-pointer ${
              livekitRoomState === 'connected'
                ? 'bg-success text-on-success'
                : 'bg-light-on-primary/15 hover:bg-light-on-primary/25'
            }`}
          >
            <span className="material-symbols-outlined text-base">podcasts</span>
            <span className="hidden sm:inline">
              {livekitRoomState === 'connecting'
                ? 'Connecting...'
                : livekitRoomState === 'connected'
                ? 'LiveKit Connected'
                : 'Connect LiveKit'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMicOn((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-label font-semibold flex items-center gap-1 cursor-pointer ${
              micOn ? 'bg-light-on-primary/15' : 'bg-light-error text-light-on-error'
            }`}
          >
            <span className="material-symbols-outlined text-base">{micOn ? 'mic' : 'mic_off'}</span>
          </button>
          <button
            type="button"
            onClick={() => setCamOn((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-label font-semibold flex items-center gap-1 cursor-pointer ${
              camOn ? 'bg-light-on-primary/15' : 'bg-light-error text-light-on-error'
            }`}
          >
            <span className="material-symbols-outlined text-base">{camOn ? 'videocam' : 'videocam_off'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSharing((v) => !v);
              showToast(!sharing ? 'Screen share mode enabled.' : 'Screen share stopped.');
            }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-label font-semibold flex items-center gap-1 cursor-pointer ${
              sharing ? 'bg-success text-on-success' : 'bg-light-on-primary/15'
            }`}
          >
            <span className="material-symbols-outlined text-base">screen_share</span>
          </button>
          <button
            type="button"
            onClick={handleRaiseHand}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-label font-semibold flex items-center gap-1 cursor-pointer ${
              handRaised ? 'bg-warning text-on-warning' : 'bg-light-on-primary/15'
            }`}
            title="Raise hand"
          >
            <span className="material-symbols-outlined text-base">front_hand</span>
          </button>

          {isStaff && activeSession && activeSession.status !== 'ended' && (
            <button
              type="button"
              onClick={() => void handleToggleSessionStatus(activeSession.status === 'live' ? 'ended' : 'live')}
              className="px-3 py-1.5 rounded-lg bg-light-error text-light-on-error text-xs font-label font-bold cursor-pointer"
            >
              {activeSession.status === 'live' ? 'End Session' : 'Go Live'}
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(isStaff ? 'teacher' : 'student')}
            className="px-3 py-1.5 rounded-lg bg-light-surface-container-lowest text-light-primary text-xs font-label font-bold cursor-pointer"
          >
            Exit
          </button>
        </div>
      </header>

      {/* Main 3-Zone Studio */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3">
        {/* Left Drawing Tool Rail */}
        <aside className="lg:col-span-1 bg-dark-surface-container rounded-xl p-2 flex lg:flex-col items-center justify-between gap-2">
          <div className="flex flex-wrap lg:flex-col gap-1.5 justify-center">
            {[
              { id: 'pointer', icon: 'arrow_selector_tool', label: 'Interact STEM' },
              { id: 'pen', icon: 'edit', label: 'Pen' },
              { id: 'highlighter', icon: 'ink_highlighter', label: 'Highlight' },
              { id: 'line', icon: 'diagonal_line', label: 'Straight Line' },
              { id: 'rect', icon: 'rectangle', label: 'Rectangle' },
              { id: 'circle', icon: 'circle', label: 'Circle' },
              { id: 'text', icon: 'title', label: 'Text Label' },
              { id: 'eraser', icon: 'ink_eraser', label: 'Eraser' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setDrawTool(t.id as DrawTool);
                  if (t.id !== 'text') setTextDraftPos(null);
                }}
                title={t.label}
                className={`w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer ${
                  drawTool === t.id
                    ? 'bg-light-secondary text-light-on-secondary'
                    : 'bg-dark-surface-container-high text-dark-on-surface hover:bg-dark-primary-container'
                }`}
              >
                <span className="material-symbols-outlined text-base">{t.icon}</span>
              </button>
            ))}
          </div>

          <div className="flex lg:flex-col items-center gap-1.5">
            {['#0F294A', '#1D4ED8', '#BA1A1A', '#15803D', '#F59E0B', '#FFFFFF'].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setInkColor(c);
                  if (drawTool === 'pointer' || drawTool === 'eraser') setDrawTool('pen');
                }}
                aria-label={`Color ${c}`}
                className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                  inkColor === c ? 'border-light-secondary scale-110' : 'border-white/20'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
            <select
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              aria-label="Brush thickness"
              className="mt-1 h-7 px-1 rounded bg-dark-surface-container-high text-[10px] text-white"
            >
              <option value={2}>2px</option>
              <option value={4}>4px</option>
              <option value={8}>8px</option>
              <option value={14}>14px</option>
            </select>
          </div>

          <div className="flex lg:flex-col gap-1.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!activePage?.strokes.length}
              title="Undo Stroke"
              className="w-9 h-9 rounded-lg bg-dark-surface-container-high text-white disabled:opacity-40 flex items-center justify-center cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">undo</span>
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!(redoByPage[activePage?.pageId || '']?.length)}
              title="Redo Stroke"
              className="w-9 h-9 rounded-lg bg-dark-surface-container-high text-white disabled:opacity-40 flex items-center justify-center cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">redo</span>
            </button>
            <button
              type="button"
              onClick={handleClearCurrentPage}
              title="Clear Current Page"
              className="w-9 h-9 rounded-lg bg-light-error/80 text-white flex items-center justify-center cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">delete_sweep</span>
            </button>
          </div>
        </aside>

        {/* Center Multi-Page Whiteboard & STEM Modeling Canvas */}
        <section className="lg:col-span-8 flex flex-col gap-3">
          {/* Multi-Page Bar & STEM Mode Tabs */}
          <div className="bg-dark-surface-container rounded-xl p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPageIdx === 0}
                  onClick={() => setCurrentPageIdx((i) => Math.max(0, i - 1))}
                  className="px-2 py-1 rounded bg-dark-surface-container-high text-white text-xs disabled:opacity-40 cursor-pointer"
                >
                  ◀ Prev
                </button>
                <span className="px-2.5 py-1 rounded bg-dark-surface-container-lowest font-mono text-xs text-white">
                  Page {currentPageIdx + 1} / {pages.length}
                </span>
                <button
                  type="button"
                  disabled={currentPageIdx >= pages.length - 1}
                  onClick={() => setCurrentPageIdx((i) => Math.min(pages.length - 1, i + 1))}
                  className="px-2 py-1 rounded bg-dark-surface-container-high text-white text-xs disabled:opacity-40 cursor-pointer"
                >
                  Next ▶
                </button>
                <button
                  type="button"
                  onClick={handleAddPage}
                  className="px-2.5 py-1 rounded bg-light-secondary text-light-on-secondary text-xs font-semibold cursor-pointer"
                >
                  + Page
                </button>
                <button
                  type="button"
                  onClick={handleDuplicatePage}
                  className="px-2 py-1 rounded bg-dark-surface-container-high text-white text-xs cursor-pointer"
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  onClick={handleDeleteCurrentPage}
                  className="px-2 py-1 rounded bg-light-error/80 text-white text-xs cursor-pointer"
                >
                  Remove Page
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {isStaff && (
                  <button
                    type="button"
                    disabled={savingBoard}
                    onClick={() => void handleSaveWhiteboard()}
                    className="px-3 py-1 rounded bg-success text-on-success text-xs font-bold disabled:opacity-60 cursor-pointer inline-flex items-center gap-1"
                  >
                    <span className="material-symbols-outlined text-sm">save</span>
                    <span>{savingBoard ? 'Saving...' : 'Save Board'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportPng}
                  className="px-2.5 py-1 rounded bg-dark-primary text-dark-on-primary text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-sm">download</span>
                  <span>PNG</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/10">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'biology', label: 'Biology Diagrams' },
                  { id: 'atomic', label: 'Atomic & Bonding' },
                  { id: 'math', label: 'Math Graph' },
                  { id: 'newton', label: "Newton's Laws" },
                  { id: 'lab', label: '3D Labs' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setStemMode(m.id as StemMode)}
                    className={`px-2.5 py-1 rounded-lg font-label text-[11px] font-semibold cursor-pointer ${
                      stemMode === m.id
                        ? 'bg-light-secondary text-light-on-secondary'
                        : 'bg-dark-surface-container-high text-dark-on-surface hover:bg-dark-primary-container'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1">
                {(['white', 'graph', 'lined', 'black'] as BoardStyle[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => handleSetBoardBackground(st)}
                    className={`px-2 py-0.5 rounded text-[11px] font-label capitalize cursor-pointer ${
                      boardStyle === st
                        ? 'bg-dark-primary text-dark-on-primary font-bold'
                        : 'bg-dark-surface-container-high text-dark-on-surface'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Interactive Board */}
          <div
            style={boardBgStyle}
            className={`relative flex-1 rounded-xl p-5 flex flex-col justify-between gap-4 border border-light-outline-variant/40 min-h-[450px] overflow-hidden ${
              boardStyle === 'black'
                ? 'bg-dark-surface-container-lowest text-dark-on-surface'
                : 'bg-light-surface-container-lowest text-light-on-surface'
            }`}
          >
            {/* Drawing Canvas Overlay */}
            <canvas
              ref={canvasRef}
              width={920}
              height={460}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              className={`absolute inset-0 w-full h-full z-10 touch-none ${
                drawTool === 'pointer' ? 'pointer-events-none' : 'cursor-crosshair'
              }`}
            />

            {/* Inline Text Placement Box */}
            {textDraftPos && (
              <form
                onSubmit={handlePlaceTextAnnotation}
                className="absolute top-3 left-3 z-20 flex items-center gap-1.5 bg-light-surface-container-lowest text-light-primary p-1.5 rounded-lg border border-light-primary shadow-md text-xs"
              >
                <input
                  type="text"
                  autoFocus
                  value={textDraftValue}
                  onChange={(e) => setTextDraftValue(e.target.value)}
                  placeholder="Type annotation & Enter..."
                  className="h-7 px-2 rounded border border-light-outline-variant text-xs"
                />
                <button
                  type="submit"
                  className="px-2.5 h-7 rounded bg-light-primary text-white font-semibold cursor-pointer"
                >
                  Place
                </button>
                <button
                  type="button"
                  onClick={() => setTextDraftPos(null)}
                  className="px-2 h-7 rounded border border-light-outline-variant cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            )}

            {/* STEM Mode Underlay */}
            {stemMode === 'biology' && (
              <div className="relative z-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg">
                      {bioMod === 'circulatory'
                        ? 'Circulatory System — Human Heart'
                        : bioMod === 'respiratory'
                        ? 'Respiratory System — Lungs & Alveoli'
                        : bioMod === 'digestive'
                        ? 'Digestive System — GI Tract & Enzymes'
                        : '3D Cell Structure & Organelles'}
                    </h2>
                    <p className="text-xs opacity-80">
                      {bioMod === 'circulatory'
                        ? 'Right Atrium receives deoxygenated blood; Left Ventricle pumps via Aorta.'
                        : bioMod === 'respiratory'
                        ? 'Diaphragm contraction lowers pressure; O₂/CO₂ diffuse across alveolar walls.'
                        : bioMod === 'digestive'
                        ? 'Amylase, Pepsin (pH 1.5), and Villi absorption along the GI tract.'
                        : 'ATP synthesis (Mitochondria) & protein packaging (Golgi Apparatus).'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span>Rotate: {bioRotate}°</span>
                    <input
                      type="range"
                      min={-45}
                      max={45}
                      value={bioRotate}
                      onChange={(e) => setBioRotate(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                  <div className="md:col-span-4 flex flex-col gap-2">
                    {[
                      { id: 'cell', label: '3D Cell & Organelles' },
                      { id: 'circulatory', label: 'Human Heart (72 BPM)' },
                      { id: 'respiratory', label: 'Lungs & Alveoli' },
                      { id: 'digestive', label: 'Digestive GI Tract' },
                    ].map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setBioMod(b.id as BioModule)}
                        className={`p-2.5 rounded-lg border text-left font-label text-xs font-semibold cursor-pointer ${
                          bioMod === b.id
                            ? 'bg-light-secondary text-light-on-secondary border-light-secondary'
                            : 'bg-light-surface-container-low text-light-primary border-light-outline-variant'
                        }`}
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>

                  <div className="md:col-span-8 bg-dark-surface-container rounded-xl p-4 flex items-center justify-center">
                    <svg
                      viewBox="0 0 280 155"
                      className="w-full max-w-md h-52 transition-transform"
                      style={{ transform: `rotate(${bioRotate}deg)` }}
                    >
                      {bioMod === 'circulatory' && (
                        <>
                          <path
                            d="M140 135 C90 112 70 80 78 52 C86 30 118 32 140 52 C162 32 194 30 202 52 C210 80 190 112 140 135 Z"
                            fill="#BA1A1A"
                            stroke="#FFFFFF"
                            strokeWidth="2"
                          />
                          <line x1="140" y1="54" x2="140" y2="130" stroke="#FFFFFF" strokeWidth="2" strokeDasharray="4 3" />
                          <text x="108" y="82" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            RA / RV
                          </text>
                          <text x="172" y="82" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            LA / LV
                          </text>
                        </>
                      )}
                      {bioMod === 'respiratory' && (
                        <>
                          <line x1="140" y1="18" x2="140" y2="55" stroke="#D5E3FF" strokeWidth="6" />
                          <ellipse cx="105" cy="88" rx="34" ry="44" fill="#1D4ED8" stroke="#FFFFFF" strokeWidth="2" />
                          <ellipse cx="175" cy="88" rx="34" ry="44" fill="#1D4ED8" stroke="#FFFFFF" strokeWidth="2" />
                          <text x="105" y="92" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            Right Lung
                          </text>
                          <text x="175" y="92" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            Left Lung
                          </text>
                        </>
                      )}
                      {bioMod === 'digestive' && (
                        <>
                          <path
                            d="M140 16 L140 48 Q115 62 125 82 Q155 95 140 115 Q110 130 155 135"
                            fill="none"
                            stroke="#D2BBFF"
                            strokeWidth="10"
                            strokeLinecap="round"
                          />
                          <text x="178" y="75" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            Stomach (HCl)
                          </text>
                          <text x="178" y="122" fill="#D5E3FF" fontSize="10" fontWeight="600">
                            Small Intestine
                          </text>
                        </>
                      )}
                      {bioMod === 'cell' && (
                        <>
                          <ellipse cx="140" cy="78" rx="115" ry="62" fill="#183152" stroke="#B0C8F1" strokeWidth="2.5" />
                          <circle cx="115" cy="74" r="24" fill="#5A00C6" stroke="#FFFFFF" strokeWidth="1.5" />
                          <text x="115" y="78" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="600">
                            Nucleus
                          </text>
                          <ellipse cx="195" cy="58" rx="22" ry="11" fill="#BA1A1A" stroke="#FFDAD6" strokeWidth="1.5" />
                          <text x="195" y="61" textAnchor="middle" fill="#FFFFFF" fontSize="8" fontWeight="600">
                            Mitochondria
                          </text>
                          <path
                            d="M 165 98 Q 185 90 205 98 M 168 106 Q 185 98 202 106 M 172 114 Q 185 106 198 114"
                            fill="none"
                            stroke="#B7C4FF"
                            strokeWidth="3"
                            strokeLinecap="round"
                          />
                          <text x="185" y="127" textAnchor="middle" fill="#D5E3FF" fontSize="9" fontWeight="600">
                            Golgi Body
                          </text>
                        </>
                      )}
                    </svg>
                  </div>
                </div>
              </div>
            )}

            {stemMode === 'atomic' && (
              <div className="relative z-0 grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="rounded-xl bg-dark-surface-container p-4 text-white space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-title text-sm font-bold">
                      {atomicModel === 'bohr' ? 'Bohr Atomic Model — Carbon (Z=6)' : 'Rutherford Nuclear Model'}
                    </span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setAtomicModel('bohr')}
                        className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                          atomicModel === 'bohr' ? 'bg-light-secondary' : 'bg-white/10'
                        }`}
                      >
                        Bohr
                      </button>
                      <button
                        type="button"
                        onClick={() => setAtomicModel('rutherford')}
                        className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                          atomicModel === 'rutherford' ? 'bg-light-secondary' : 'bg-white/10'
                        }`}
                      >
                        Rutherford
                      </button>
                    </div>
                  </div>
                  <svg viewBox="0 0 260 150" className="w-full h-44">
                    {atomicModel === 'bohr' ? (
                      <>
                        <circle cx="130" cy="75" r="14" fill="#BA1A1A" stroke="#FFFFFF" strokeWidth="2" />
                        <text x="130" y="79" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontWeight="700">
                          6p⁺ 6n⁰
                        </text>
                        <circle cx="130" cy="75" r="36" fill="none" stroke="#B0C8F1" strokeWidth="1.5" />
                        <circle cx="130" cy="75" r="60" fill="none" stroke="#B7C4FF" strokeWidth="1.5" />
                        <circle cx="166" cy="75" r="4" fill="#D2BBFF" />
                        <circle cx="94" cy="75" r="4" fill="#D2BBFF" />
                        <circle cx="130" cy="15" r="4" fill="#B7C4FF" />
                        <circle cx="190" cy="75" r="4" fill="#B7C4FF" />
                        <circle cx="130" cy="135" r="4" fill="#B7C4FF" />
                        <circle cx="70" cy="75" r="4" fill="#B7C4FF" />
                      </>
                    ) : (
                      <>
                        <circle cx="130" cy="75" r="10" fill="#BA1A1A" stroke="#FFFFFF" strokeWidth="2" />
                        <ellipse
                          cx="130"
                          cy="75"
                          rx="70"
                          ry="25"
                          transform="rotate(25 130 75)"
                          fill="none"
                          stroke="#B0C8F1"
                          strokeWidth="1.5"
                        />
                        <ellipse
                          cx="130"
                          cy="75"
                          rx="70"
                          ry="25"
                          transform="rotate(-35 130 75)"
                          fill="none"
                          stroke="#D2BBFF"
                          strokeWidth="1.5"
                        />
                      </>
                    )}
                  </svg>
                </div>

                <div className="rounded-xl bg-light-surface-container-low border border-light-outline-variant p-4 text-light-primary space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-title text-sm font-bold">Molecular Bonding Explorer</span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setBondMol('h2o')}
                        className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                          bondMol === 'h2o' ? 'bg-light-primary text-white' : 'bg-white'
                        }`}
                      >
                        H₂O
                      </button>
                      <button
                        type="button"
                        onClick={() => setBondMol('co2')}
                        className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                          bondMol === 'co2' ? 'bg-light-primary text-white' : 'bg-white'
                        }`}
                      >
                        CO₂
                      </button>
                    </div>
                  </div>
                  <svg viewBox="0 0 220 120" className="w-full h-36">
                    {bondMol === 'h2o' ? (
                      <>
                        <line x1="110" y1="45" x2="65" y2="85" stroke="#0F294A" strokeWidth="4" />
                        <line x1="110" y1="45" x2="155" y2="85" stroke="#0F294A" strokeWidth="4" />
                        <circle cx="110" cy="45" r="18" fill="#BA1A1A" />
                        <text x="110" y="50" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                          O
                        </text>
                        <circle cx="65" cy="85" r="12" fill="#1D4ED8" />
                        <text x="65" y="89" textAnchor="middle" fill="#FFFFFF" fontSize="11">
                          H
                        </text>
                        <circle cx="155" cy="85" r="12" fill="#1D4ED8" />
                        <text x="155" y="89" textAnchor="middle" fill="#FFFFFF" fontSize="11">
                          H
                        </text>
                      </>
                    ) : (
                      <>
                        <line x1="55" y1="60" x2="165" y2="60" stroke="#0F294A" strokeWidth="6" />
                        <circle cx="110" cy="60" r="16" fill="#0F294A" />
                        <text x="110" y="65" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                          C
                        </text>
                        <circle cx="55" cy="60" r="16" fill="#BA1A1A" />
                        <text x="55" y="65" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                          O
                        </text>
                        <circle cx="165" cy="60" r="16" fill="#BA1A1A" />
                        <text x="165" y="65" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                          O
                        </text>
                      </>
                    )}
                  </svg>
                  <p className="text-xs font-semibold text-center">
                    {bondMol === 'h2o' ? 'H₂O: Polar Covalent • Bent 104.5°' : 'CO₂: Double Covalent • Linear 180°'}
                  </p>
                </div>
              </div>
            )}

            {stemMode === 'math' && (
              <div className="relative z-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-lg">Trigonometry &amp; Coordinate Plotter</h2>
                  <input
                    type="text"
                    value={mathFormula}
                    onChange={(e) => setMathFormula(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-light-outline-variant font-mono text-xs bg-light-surface text-light-primary"
                  />
                </div>
                <svg viewBox="0 0 400 160" className="w-full h-52 bg-light-surface-container-low rounded-xl border border-light-outline-variant/50">
                  <line x1="20" y1="80" x2="380" y2="80" stroke="#74777F" strokeWidth="1.5" />
                  <line x1="200" y1="10" x2="200" y2="150" stroke="#74777F" strokeWidth="1.5" />
                  <path
                    d="M 20 80 Q 65 20, 110 80 T 200 80 T 290 80 T 380 80"
                    fill="none"
                    stroke="#1D4ED8"
                    strokeWidth="3"
                  />
                  <text x="210" y="28" fill="#0F294A" fontSize="11" fontWeight="700">
                    {mathFormula}
                  </text>
                </svg>
              </div>
            )}

            {stemMode === 'newton' && (
              <div className="relative z-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-lg">Newton’s 2nd Law Live Simulation (F = m · a)</h2>
                  <span className="px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-mono text-xs font-bold">
                    a = {accel} m/s²
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <label className="block space-y-1">
                    <span className="font-semibold">Applied Force F = {forceN} N</span>
                    <input
                      type="range"
                      min={5}
                      max={60}
                      value={forceN}
                      onChange={(e) => setForceN(Number(e.target.value))}
                      className="w-full"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-semibold">Block Mass m = {massKg} kg</span>
                    <input
                      type="range"
                      min={1}
                      max={20}
                      value={massKg}
                      onChange={(e) => setMassKg(Number(e.target.value))}
                      className="w-full"
                    />
                  </label>
                </div>
                <svg viewBox="0 0 360 120" className="w-full h-36 bg-light-surface-container-low rounded-xl">
                  <line x1="20" y1="92" x2="340" y2="92" stroke="#0F294A" strokeWidth="3" />
                  <rect x="90" y="42" width="60" height="50" rx="6" fill="#1D4ED8" />
                  <text x="120" y="72" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                    {massKg} kg
                  </text>
                  <line x1="155" y1="67" x2={165 + forceN * 2} y2="67" stroke="#BA1A1A" strokeWidth="4" />
                  <text x={170 + forceN * 2} y="71" fill="#BA1A1A" fontSize="11" fontWeight="700">
                    F = {forceN} N
                  </text>
                </svg>
              </div>
            )}

            {stemMode === 'lab' && (
              <div className="relative z-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-lg">Shared Virtual Science &amp; Math Lab</h2>
                  <button
                    type="button"
                    onClick={() => navigate('science-lab')}
                    className="px-3 py-1 rounded bg-light-primary text-white text-xs font-semibold cursor-pointer"
                  >
                    Open Full 56-Sim Lab →
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {[
                    { id: 'sim-5', title: 'H₂O Polar Bonding (3D)', sub: 'Chemistry' },
                    { id: 'sim-9', title: '3D Eukaryotic Cell', sub: 'Biology' },
                    { id: 'sim-1', title: '3D Solenoid Field', sub: 'Physics' },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => navigate('sim-player')}
                      className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant text-left hover:border-light-secondary cursor-pointer"
                    >
                      <span className="text-[10px] font-bold text-light-secondary uppercase">{s.sub}</span>
                      <p className="font-title text-sm font-bold text-light-primary mt-1">{s.title}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="relative z-0 flex flex-wrap items-center justify-between gap-2 text-[11px] opacity-80 pt-2 border-t border-light-outline-variant/30">
              <span>
                Tool: <strong>{drawTool.toUpperCase()}</strong> • {activePage.title} ({activePage.strokes.length} strokes)
              </span>
              <span>
                {lastBoardSync ? `Synced ${lastBoardSync.slice(11, 19)} UTC` : 'Multi-page board ready'}
              </span>
            </div>
          </div>
        </section>

        {/* Right Participant Strip & Live Chat */}
        <aside className="lg:col-span-3 flex flex-col gap-3">
          <div className="bg-dark-surface-container rounded-xl p-3 space-y-2.5">
            <div className="relative rounded-lg overflow-hidden h-36 bg-dark-surface">
              <SafeImage
                src={IMAGES.chandSir}
                alt={activeSession?.teacherName || 'ERI Faculty Live'}
                className="w-full h-full object-cover object-top"
                fallbackText="Host"
              />
              <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold">
                {activeSession?.teacherName || 'Dr. Rajeshwar Mishra'} (Host)
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-dark-on-surface/80 px-1">
              <span>{activeSession?.classLevel || 'Class 12'} • {activeSession?.board || 'CBSE'}</span>
              <span>{activeSession?.durationMinutes || 60} min</span>
            </div>
          </div>

          <div className="flex-1 bg-dark-surface-container rounded-xl p-3 flex flex-col justify-between gap-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-title text-sm font-bold text-white">Live Classroom Chat</h3>
                <span className="font-mono text-[10px] text-dark-primary">{chatMessages.length} msgs</span>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto text-xs pr-1">
                {chatMessages.length === 0 ? (
                  <p className="text-dark-on-surface/60 text-xs">
                    No messages yet. Ask a doubt or raise your hand below.
                  </p>
                ) : (
                  chatMessages.map((m) => (
                    <div
                      key={m.msgId}
                      className={`p-2 rounded-lg ${
                        m.messageType === 'hand_raise'
                          ? 'bg-warning/20 border border-warning/40'
                          : 'bg-dark-surface-container-high'
                      }`}
                    >
                      <div className="flex justify-between gap-2">
                        <p className="font-bold text-dark-primary truncate">{m.senderName}</p>
                        <span className="text-[10px] opacity-60">{m.createdAt.slice(11, 16)}</span>
                      </div>
                      <p className="text-dark-on-surface mt-0.5">{m.body}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
            <form onSubmit={handleSendChat} className="flex gap-1.5">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Message class..."
                className="flex-1 h-9 px-2.5 rounded-lg bg-dark-surface-container-lowest border border-dark-outline-variant text-xs text-white"
              />
              <button
                type="submit"
                disabled={sendingChat}
                className="px-3 rounded-lg bg-light-secondary text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                Send
              </button>
            </form>
          </div>
        </aside>
      </div>

      {/* Staff Schedule New Session Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest text-light-on-surface p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg text-light-primary">Launch / Schedule Live Class</h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <form onSubmit={handleCreateSession} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Session Title</label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Class 12 Electrochemistry Live Doubt Workshop"
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Subject</label>
                  <select
                    value={newSubject}
                    onChange={(e) => setNewSubject(e.target.value)}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option>Biology</option>
                    <option>Chemistry</option>
                    <option>Physics</option>
                    <option>Mathematics</option>
                    <option>Science</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Class Level</label>
                  <select
                    value={newClassLevel}
                    onChange={(e) => setNewClassLevel(e.target.value)}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option>Class 12</option>
                    <option>Class 11</option>
                    <option>Class 10</option>
                    <option>IGCSE 10</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Target Batch</label>
                  <input
                    type="text"
                    value={newBatchId}
                    onChange={(e) => setNewBatchId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Classroom Mode</label>
                  <select
                    value={newMode}
                    onChange={(e) => setNewMode(e.target.value as 'livekit' | 'external' | 'whiteboard_only')}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="livekit">LiveKit + Whiteboard</option>
                    <option value="whiteboard_only">Whiteboard Studio</option>
                    <option value="external">External Meet/Zoom Link</option>
                  </select>
                </div>
              </div>
              {newMode === 'external' && (
                <div>
                  <label className="block font-semibold mb-1">Meeting Link (HTTPS)</label>
                  <input
                    type="url"
                    value={newMeetingUrl}
                    onChange={(e) => setNewMeetingUrl(e.target.value)}
                    placeholder="https://meet.example.com/eri-batch"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(false)}
                  className="px-4 py-2 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSession}
                  className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingSession ? 'Starting...' : 'Start Live Class'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attendance Roster Modal (Staff/Admin) */}
      {showRosterModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest text-light-on-surface p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg text-light-primary">Live Class Attendance</h3>
                <p className="text-[11px] text-light-on-surface-variant">
                  {activeSession?.title || 'Active Session'} • {attendanceList.length} Joined
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRosterModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
              {attendanceList.length === 0 ? (
                <p className="text-light-on-surface-variant">No participants recorded yet.</p>
              ) : (
                attendanceList.map((a) => (
                  <div
                    key={a.attendanceId}
                    className="p-2.5 rounded-lg bg-light-surface-container-low flex items-center justify-between"
                  >
                    <div>
                      <p className="font-bold text-light-primary">{a.userName}</p>
                      <p className="text-[10px] text-light-on-surface-variant">
                        {a.role.toUpperCase()} {a.studentId ? `• ${a.studentId}` : ''}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-mono text-[10px] font-bold">
                      {a.status}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className="flex justify-between items-center pt-2">
              {activeSession && (
                <button
                  type="button"
                  onClick={async () => {
                    await deleteLiveClassApi(activeSession.sessionId);
                    setSessions((prev) => prev.filter((s) => s.sessionId !== activeSession.sessionId));
                    setShowRosterModal(false);
                    showToast('Session removed.');
                  }}
                  className="px-3 py-1.5 rounded-lg text-light-error border border-light-error/30 text-xs font-semibold cursor-pointer"
                >
                  Delete Session
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowRosterModal(false)}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer ml-auto"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
