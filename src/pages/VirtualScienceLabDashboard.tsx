import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAdminOrManagerRole } from '../services/authService';
import { SimulationCatalogItem, SimulationCatalogStats } from '../types';
import { createSimulationApi, fetchSimulationsApi, updateSimulationApi } from '../services/apiService';

export const VirtualScienceLabDashboard: React.FC = () => {
  const {
    navigate,
    currentUser,
    simulations: contextSimulations,
    addSimulation,
    toggleSimulationEnabled,
    toggleSimulationPublished,
    launchSimulation,
    activeLabSubject,
    setActiveLabSubject,
    showToast,
  } = useApp();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [curriculumFilter, setCurriculumFilter] = useState('All');
  const [modeFilter, setModeFilter] = useState('All');
  const [difficultyFilter, setDifficultyFilter] = useState('All');
  const [showRegisterForm, setShowRegisterForm] = useState(false);

  const [serverSims, setServerSims] = useState<SimulationCatalogItem[] | null>(null);
  const [stats, setStats] = useState<SimulationCatalogStats | null>(null);
  const [myObservedCount, setMyObservedCount] = useState(0);
  const [loadingSims, setLoadingSims] = useState(false);
  const [creatingSim, setCreatingSim] = useState(false);

  // Add simulation form
  const [newTitle, setNewTitle] = useState('');
  const [newSubject, setNewSubject] = useState<'Physics' | 'Chemistry' | 'Biology' | 'Mathematics'>('Physics');
  const [newClassRange, setNewClassRange] = useState('Class 9–12');
  const [newBoard, setNewBoard] = useState<'All' | 'CBSE' | 'IGCSE'>('All');
  const [newTopic, setNewTopic] = useState('Interactive Investigation');
  const [newDifficulty, setNewDifficulty] = useState<'Beginner' | 'Intermediate' | 'Advanced'>('Intermediate');
  const [newMode, setNewMode] = useState<'3D' | '2D'>('2D');
  const [newFormula, setNewFormula] = useState('E = h·ν');
  const [newDescription, setNewDescription] = useState('');

  const isStaff =
    isAdminOrManagerRole(currentUser?.role) ||
    currentUser?.role === 'teacher';

  const loadCatalog = async () => {
    if (!currentUser) return;
    setLoadingSims(true);
    try {
      const res = await fetchSimulationsApi();
      setServerSims(res.simulations);
      setStats(res.stats);
      setMyObservedCount(res.myObservedModulesCount);
    } catch {
      // Fallback to synced context simulations when offline
    } finally {
      setLoadingSims(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid]);

  const activeCatalog = serverSims ?? contextSimulations;

  const computedStats: SimulationCatalogStats = stats ?? {
    total: activeCatalog.length,
    physics: activeCatalog.filter((s) => s.subject === 'Physics').length,
    chemistry: activeCatalog.filter((s) => s.subject === 'Chemistry').length,
    biology: activeCatalog.filter((s) => s.subject === 'Biology').length,
    mathematics: activeCatalog.filter((s) => s.subject === 'Mathematics').length,
  };

  const filtered = activeCatalog.filter((s) => {
    if (!isStaff && (!s.enabled || !s.published)) return false;
    const matchSub = activeLabSubject === 'All' || s.subject === activeLabSubject;
    const matchCur =
      curriculumFilter === 'All' ||
      s.curriculum === curriculumFilter ||
      s.board === curriculumFilter ||
      s.curriculum === 'All';
    const matchMode = modeFilter === 'All' || s.mode === modeFilter;
    const matchDiff = difficultyFilter === 'All' || s.difficulty === difficultyFilter;
    const q = search.trim().toLowerCase();
    const matchQ =
      !q ||
      s.title.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      (s.topic || '').toLowerCase().includes(q) ||
      s.formula.toLowerCase().includes(q);
    return matchSub && matchCur && matchMode && matchDiff && matchQ;
  });

  const handleRegisterSim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      showToast('Enter simulation title.');
      return;
    }
    const defaultRenderer =
      newSubject === 'Physics'
        ? newMode === '3D'
          ? 'solenoid'
          : 'projectile'
        : newSubject === 'Chemistry'
        ? newMode === '3D'
          ? 'h2o'
          : 'titration'
        : newSubject === 'Biology'
        ? newMode === '3D'
          ? 'cell'
          : 'heart_cycle'
        : newMode === '3D'
        ? 'solid_3d'
        : 'quadratic';

    if (currentUser && isStaff) {
      setCreatingSim(true);
      try {
        await createSimulationApi({
          title: newTitle.trim(),
          subject: newSubject,
          classRange: newClassRange.trim() || 'Class 9–12',
          board: newBoard,
          topic: newTopic.trim() || newSubject,
          difficulty: newDifficulty,
          mode: newMode,
          formula: newFormula.trim() || 'y = f(x)',
          description:
            newDescription.trim() ||
            `Custom faculty-registered ${newMode} ${newSubject} simulation for ${newClassRange}.`,
          rendererKey: defaultRenderer,
        });
        await loadCatalog();
        setNewTitle('');
        setNewDescription('');
        setShowRegisterForm(false);
        showToast('New virtual simulation saved to database catalog.');
        return;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not save simulation.');
      } finally {
        setCreatingSim(false);
      }
    } else {
      addSimulation({
        title: newTitle.trim(),
        subject: newSubject,
        classRange: newClassRange,
        curriculum: newBoard,
        difficulty: newDifficulty,
        mode: newMode,
        enabled: true,
        published: true,
        duration: '15 min',
        description:
          newDescription.trim() ||
          `Custom faculty-registered ${newMode} ${newSubject} simulation for ${newClassRange}.`,
        formula: newFormula.trim() || 'y = f(x)',
        simPreset: defaultRenderer,
      });
      setNewTitle('');
      setShowRegisterForm(false);
      showToast('New virtual simulation registered.');
    }
  };

  const handleToggleEnabled = async (sim: SimulationCatalogItem) => {
    const simId = sim.simulationId || sim.id;
    try {
      await updateSimulationApi(simId, { enabled: !sim.enabled });
      await loadCatalog();
      showToast(`${sim.title} ${!sim.enabled ? 'enabled' : 'disabled'}.`);
    } catch {
      toggleSimulationEnabled(sim.id);
    }
  };

  const handleTogglePublished = async (sim: SimulationCatalogItem) => {
    const simId = sim.simulationId || sim.id;
    try {
      await updateSimulationApi(simId, { published: !sim.published });
      await loadCatalog();
      showToast(`${sim.title} ${!sim.published ? 'published' : 'moved to draft'}.`);
    } catch {
      toggleSimulationPublished(sim.id);
    }
  };

  const labWings = [
    {
      sub: 'Physics' as const,
      count: computedStats.physics,
      desc: 'Electromagnetism, Optics, Circuits, Wave Harmonics & Photoelectric Effect',
      icon: 'bolt',
    },
    {
      sub: 'Chemistry' as const,
      count: computedStats.chemistry,
      desc: 'Molecular VSEPR, NaCl Crystal Lattice, Acid-Base Titration & Gas Kinetics',
      icon: 'biotech',
    },
    {
      sub: 'Biology' as const,
      count: computedStats.biology,
      desc: '3D Eukaryotic Cell, DNA Double Helix, Cardiac Cycle, Nephron & Mendelian Cross',
      icon: 'genetics',
    },
    {
      sub: 'Mathematics' as const,
      count: computedStats.mathematics,
      desc: 'Trigonometric Circle, Quadratics, Calculus Derivatives, Vectors & 3D Solids',
      icon: 'calculate',
    },
  ];

  return (
    <div className="min-h-screen flex bg-light-background text-light-on-background">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-light-primary text-light-on-primary flex flex-col justify-between transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="p-5 flex items-center gap-3 border-b border-light-on-primary/15">
            <SafeImage
              src={IMAGES.logo}
              alt="ERI Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-sm leading-tight">ERI Virtual Labs</p>
              <p className="text-[11px] text-light-primary-container/80">{computedStats.total} STEM &amp; Math Labs</p>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {(
              [
                { id: 'All', label: `All Labs (${computedStats.total})`, icon: 'science' },
                { id: 'Physics', label: `Physics (${computedStats.physics})`, icon: 'bolt' },
                { id: 'Chemistry', label: `Chemistry (${computedStats.chemistry})`, icon: 'biotech' },
                { id: 'Biology', label: `Biology (${computedStats.biology})`, icon: 'genetics' },
                { id: 'Mathematics', label: `Mathematics (${computedStats.mathematics})`, icon: 'calculate' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveLabSubject(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-label text-xs font-semibold cursor-pointer ${
                  activeLabSubject === item.id
                    ? 'bg-light-secondary text-light-on-secondary'
                    : 'text-light-primary-container hover:bg-light-on-primary/10'
                }`}
              >
                <span className="material-symbols-outlined text-lg">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}

            <button
              type="button"
              onClick={() => navigate('sim-player')}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-label text-xs font-semibold text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
            >
              <span className="material-symbols-outlined text-lg">view_in_ar</span>
              <span>Interactive Workbench</span>
            </button>

            <div className="pt-3 mt-3 border-t border-light-on-primary/15 space-y-1">
              <button
                type="button"
                onClick={() => navigate('classroom')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-label text-xs text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">cast_for_education</span>
                <span>Live Classroom</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('student')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-label text-xs text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">school</span>
                <span>Student Portal</span>
              </button>
            </div>
          </nav>
        </div>

        <div className="p-4 border-t border-light-on-primary/15">
          <button
            type="button"
            onClick={() => navigate(isStaff ? 'admin' : 'home')}
            className="w-full py-2 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 text-xs font-label font-semibold cursor-pointer"
          >
            {isStaff ? 'Admin ERP Home' : 'ERI Homepage'}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="lg:hidden p-2 rounded-md border border-light-outline-variant text-light-primary cursor-pointer"
              aria-label="Toggle science lab sidebar"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
            <div>
              <h1 className="font-display text-lg text-light-primary">
                Virtual Science &amp; Mathematics Laboratory
                {activeLabSubject !== 'All' ? ` — ${activeLabSubject}` : ''}
              </h1>
              <p className="text-xs text-light-on-surface-variant">
                {computedStats.total} CBSE &amp; IGCSE Simulations · Observed Notebooks: {myObservedCount} /{' '}
                {computedStats.total}
                {loadingSims ? ' · Syncing...' : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('sim-player')}
            className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
          >
            Open Active Workbench
          </button>
        </header>

        <main className="p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {/* 4 Subject Wing Selectors */}
          <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {labWings.map((cat) => {
              const selected = activeLabSubject === cat.sub;
              return (
                <button
                  key={cat.sub}
                  type="button"
                  onClick={() => setActiveLabSubject(selected ? 'All' : cat.sub)}
                  className={`text-left rounded-xl p-4 border transition-colors cursor-pointer ${
                    selected
                      ? 'bg-light-primary text-light-on-primary border-light-primary shadow-sm'
                      : 'bg-light-surface-container-lowest border-light-outline-variant/60 hover:border-light-secondary'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-2 font-display text-sm">
                      <span className="material-symbols-outlined text-lg text-light-secondary">{cat.icon}</span>
                      <span>{cat.sub}</span>
                    </div>
                    <span className="font-mono text-xs font-bold">{cat.count} Labs</span>
                  </div>
                  <p className="text-xs opacity-85 leading-relaxed">{cat.desc}</p>
                </button>
              );
            })}
          </section>

          {/* Filter Bar */}
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, topic, or formula..."
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
            />
            <select
              value={curriculumFilter}
              onChange={(e) => setCurriculumFilter(e.target.value)}
              aria-label="Filter by curriculum"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option value="All">All Curricula (CBSE &amp; IGCSE)</option>
              <option value="CBSE">CBSE</option>
              <option value="IGCSE">IGCSE</option>
            </select>
            <select
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              aria-label="Filter by mode"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option value="All">All Modes (2D / 3D)</option>
              <option value="3D">3D WebGL Interactive</option>
              <option value="2D">2D Interactive Canvas</option>
            </select>
            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
              aria-label="Filter by difficulty"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option value="All">All Difficulties</option>
              <option value="Beginner">Beginner</option>
              <option value="Intermediate">Intermediate</option>
              <option value="Advanced">Advanced</option>
            </select>
          </section>

          {/* Results Summary */}
          <div className="flex items-center justify-between text-xs text-light-on-surface-variant px-1">
            <span>
              Showing <strong className="text-light-primary">{filtered.length}</strong> simulation modules
              {activeLabSubject !== 'All' ? ` in ${activeLabSubject}` : ''}
            </span>
            {(activeLabSubject !== 'All' || search || curriculumFilter !== 'All' || modeFilter !== 'All' || difficultyFilter !== 'All') && (
              <button
                type="button"
                onClick={() => {
                  setActiveLabSubject('All');
                  setSearch('');
                  setCurriculumFilter('All');
                  setModeFilter('All');
                  setDifficultyFilter('All');
                }}
                className="font-semibold text-light-secondary hover:underline cursor-pointer"
              >
                Reset filters
              </button>
            )}
          </div>

          {/* Simulation Catalog Grid (clean typographic cards without static pill clutter) */}
          <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((sim) => {
              const simKey = sim.simulationId || sim.id;
              return (
                <article
                  key={simKey}
                  className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 shadow-xs"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-light-on-surface-variant">
                      <span className="font-bold text-light-primary">
                        {sim.subject} · {sim.mode}
                      </span>
                      <span>
                        {sim.classRange} · {sim.difficulty}
                      </span>
                    </div>
                    <h2 className="font-title text-base font-bold text-light-primary leading-snug">{sim.title}</h2>
                    <p className="text-xs text-light-on-surface-variant leading-relaxed">{sim.description}</p>
                    <p className="font-mono text-xs font-semibold text-light-secondary pt-1">{sim.formula}</p>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-light-outline-variant/40 text-xs">
                    <span className="text-light-on-surface-variant">
                      {sim.topic || sim.subject} · {sim.duration}
                      {isStaff ? ` · ${sim.enabled ? (sim.published ? 'Live' : 'Draft') : 'Disabled'}` : ''}
                    </span>
                    <button
                      type="button"
                      disabled={!sim.enabled}
                      onClick={() => launchSimulation(simKey)}
                      className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      Launch Lab
                    </button>
                  </div>
                </article>
              );
            })}
          </section>

          {/* Unified Lab Administration & Control Panel (Staff & Admin Only) */}
          {isStaff && (
            <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg text-light-primary">
                    Lab Catalog Management
                  </h2>
                  <p className="text-xs text-light-on-surface-variant">
                    Register custom simulations and toggle branch-wide visibility across Physics, Chemistry, Biology, and Mathematics.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRegisterForm((v) => !v)}
                  className="px-4 py-2 rounded-lg bg-light-secondary text-light-on-secondary font-label text-xs font-semibold cursor-pointer"
                >
                  {showRegisterForm ? 'Close Form' : '+ Register Simulation'}
                </button>
              </div>

              {showRegisterForm && (
                <form
                  onSubmit={(e) => void handleRegisterSim(e)}
                  className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant grid grid-cols-1 sm:grid-cols-6 gap-3 text-xs items-end"
                >
                  <div className="sm:col-span-2">
                    <label className="block font-semibold mb-1">Simulation Title</label>
                    <input
                      type="text"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="e.g., Faraday Electromagnetic Coil"
                      className="w-full h-9 px-3 rounded border border-light-outline-variant bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Subject</label>
                    <select
                      value={newSubject}
                      onChange={(e) =>
                        setNewSubject(e.target.value as 'Physics' | 'Chemistry' | 'Biology' | 'Mathematics')
                      }
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-white"
                    >
                      <option value="Physics">Physics</option>
                      <option value="Chemistry">Chemistry</option>
                      <option value="Biology">Biology</option>
                      <option value="Mathematics">Mathematics</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Class Range</label>
                    <input
                      type="text"
                      value={newClassRange}
                      onChange={(e) => setNewClassRange(e.target.value)}
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Board &amp; Mode</label>
                    <div className="flex gap-1">
                      <select
                        value={newBoard}
                        onChange={(e) => setNewBoard(e.target.value as 'All' | 'CBSE' | 'IGCSE')}
                        className="w-1/2 h-9 px-1 rounded border border-light-outline-variant bg-white"
                      >
                        <option value="All">All</option>
                        <option value="CBSE">CBSE</option>
                        <option value="IGCSE">IGCSE</option>
                      </select>
                      <select
                        value={newMode}
                        onChange={(e) => setNewMode(e.target.value as '3D' | '2D')}
                        className="w-1/2 h-9 px-1 rounded border border-light-outline-variant bg-white"
                      >
                        <option value="2D">2D</option>
                        <option value="3D">3D</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Formula</label>
                    <input
                      type="text"
                      value={newFormula}
                      onChange={(e) => setNewFormula(e.target.value)}
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold mb-1">Topic</label>
                    <input
                      type="text"
                      value={newTopic}
                      onChange={(e) => setNewTopic(e.target.value)}
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold mb-1">Difficulty</label>
                    <select
                      value={newDifficulty}
                      onChange={(e) => setNewDifficulty(e.target.value as 'Beginner' | 'Intermediate' | 'Advanced')}
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-white"
                    >
                      <option value="Beginner">Beginner</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Advanced">Advanced</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2 flex gap-2 items-center">
                    <input
                      type="text"
                      value={newDescription}
                      onChange={(e) => setNewDescription(e.target.value)}
                      placeholder="Short objective description..."
                      className="flex-1 h-9 px-2 rounded border border-light-outline-variant bg-white"
                    />
                    <button
                      type="submit"
                      disabled={creatingSim}
                      className="h-9 px-4 rounded bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer shrink-0"
                    >
                      {creatingSim ? 'Saving...' : 'Add Module'}
                    </button>
                  </div>
                </form>
              )}

              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-light-surface-container-lowest">
                    <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <th className="py-2 pr-3">Simulation Module</th>
                      <th className="py-2 pr-3">Subject</th>
                      <th className="py-2 pr-3">Mode</th>
                      <th className="py-2 pr-3">Engine</th>
                      <th className="py-2 text-right">Publish State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant/40">
                    {activeCatalog.map((s) => (
                      <tr key={s.simulationId || s.id}>
                        <td className="py-2 pr-3 font-bold text-light-primary">{s.title}</td>
                        <td className="py-2 pr-3">{s.subject}</td>
                        <td className="py-2 pr-3 font-mono">{s.mode}</td>
                        <td className="py-2 pr-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleEnabled(s)}
                            className={`px-2.5 py-0.5 rounded font-semibold cursor-pointer ${
                              s.enabled
                                ? 'bg-success-container text-on-success-container'
                                : 'bg-light-error-container text-light-on-error-container'
                            }`}
                          >
                            {s.enabled ? 'Enabled' : 'Disabled'}
                          </button>
                        </td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => void handleTogglePublished(s)}
                            className={`px-2.5 py-0.5 rounded font-semibold cursor-pointer ${
                              s.published
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-warning-container text-on-warning-container'
                            }`}
                          >
                            {s.published ? 'Published' : 'Draft'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
};
