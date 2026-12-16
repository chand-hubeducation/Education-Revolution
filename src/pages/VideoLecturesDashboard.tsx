import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAdminOrManagerRole } from '../services/authService';
import {
  createVideoLectureApi,
  deleteVideoLectureApi,
  fetchAdaptiveRecommendations,
  fetchVideoLecturesApi,
  saveVideoProgressApi,
  updateVideoLectureApi,
  uploadMediaWithProgressApi,
} from '../services/apiService';
import { VideoLectureV2Record } from '../types';

type VideoViewTab = 'library' | 'player' | 'analytics';

export const VideoLecturesDashboard: React.FC = () => {
  const {
    navigate,
    currentUser,
    activeVideoId,
    setActiveVideoId,
    examSessions,
    showToast,
  } = useApp();

  const isStaff =
    currentUser?.role === 'teacher' ||
    isAdminOrManagerRole(currentUser?.role);

  const [videos, setVideos] = useState<VideoLectureV2Record[]>([]);
  const [loading, setLoading] = useState(false);
  const [viewTab, setViewTab] = useState<VideoViewTab>('library');
  const [curriculum, setCurriculum] = useState<'All' | 'CBSE' | 'IGCSE'>('All');
  const [classFilter, setClassFilter] = useState('All Classes');
  const [subjectFilter, setSubjectFilter] = useState('All Subjects');
  const [chapterFilter, setChapterFilter] = useState('All Chapters');
  const [topicFilter, setTopicFilter] = useState('All Topics');
  const [search, setSearch] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Publish Lecture Modal (Staff/Admin)
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubject, setNewSubject] = useState('Biology');
  const [newClass, setNewClass] = useState('Class 12');
  const [newBoard, setNewBoard] = useState('CBSE');
  const [newChapter, setNewChapter] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [newDuration, setNewDuration] = useState('28:00');
  const [newVideoUrl, setNewVideoUrl] = useState('');
  const [newThumbnailUrl, setNewThumbnailUrl] = useState('');
  const [newPublishStatus, setNewPublishStatus] = useState<'published' | 'draft'>('published');
  const [newAccessMode, setNewAccessMode] = useState<'enrolled' | 'free' | 'paid'>('enrolled');
  const [newSummary, setNewSummary] = useState('');
  const [creatingVideo, setCreatingVideo] = useState(false);
  const [videoUploadPct, setVideoUploadPct] = useState<number | null>(null);
  const [thumbUploadPct, setThumbUploadPct] = useState<number | null>(null);

  // Interactive Player & Practice State
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState('1.0x');
  const [practiceAnswer, setPracticeAnswer] = useState<number | null>(null);
  const [practiceNotes, setPracticeNotes] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [aiRecs, setAiRecs] = useState<Array<{ topic: string; reason: string; nextAction: string; priority: string }>>([]);
  const [aiRecBusy, setAiRecBusy] = useState(false);

  const loadVideos = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const res = await fetchVideoLecturesApi();
      setVideos(res.videos || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load video lectures.');
    } finally {
      setLoading(false);
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    void loadVideos();
  }, [loadVideos]);

  const activeVideo = useMemo(
    () => videos.find((v) => v.videoId === activeVideoId) || videos[0] || null,
    [videos, activeVideoId]
  );

  useEffect(() => {
    setPracticeNotes(activeVideo?.studentNotes || '');
  }, [activeVideo?.videoId, activeVideo?.studentNotes]);

  useEffect(() => {
    if (videoRef.current) {
      const rate = Number.parseFloat(playbackSpeed);
      if (Number.isFinite(rate) && rate > 0) {
        videoRef.current.playbackRate = rate;
      }
    }
  }, [playbackSpeed, activeVideo?.videoId, viewTab]);

  const classOptions = useMemo(() => {
    const base = new Set(['Class 12', 'Class 11', 'Class 10', 'Class 8', 'IGCSE 10']);
    videos.forEach((v) => {
      if (v.classLevel) base.add(v.classLevel);
    });
    return Array.from(base);
  }, [videos]);

  const subjectOptions = useMemo(() => {
    const scoped = videos.filter((v) => {
      const matchCur = curriculum === 'All' || v.board.toLowerCase().includes(curriculum.toLowerCase()) || v.board === 'All';
      const matchCls = classFilter === 'All Classes' || v.classLevel === classFilter;
      return matchCur && matchCls;
    });
    const set = new Set<string>(scoped.map((v) => v.subject).filter(Boolean));
    if (set.size === 0) {
      ['Chemistry', 'Biology', 'Mathematics', 'Physics', 'English', 'Science'].forEach((s) => set.add(s));
    }
    return Array.from(set);
  }, [videos, curriculum, classFilter]);

  const chapters = useMemo(() => {
    const scoped = videos.filter((v) => {
      const matchCur = curriculum === 'All' || v.board.toLowerCase().includes(curriculum.toLowerCase()) || v.board === 'All';
      const matchCls = classFilter === 'All Classes' || v.classLevel === classFilter;
      const matchSub = subjectFilter === 'All Subjects' || v.subject === subjectFilter;
      return matchCur && matchCls && matchSub;
    });
    return Array.from(new Set(scoped.map((v) => v.chapter).filter(Boolean)));
  }, [videos, curriculum, classFilter, subjectFilter]);

  const topics = useMemo(() => {
    const scoped = videos.filter((v) => {
      const matchCur = curriculum === 'All' || v.board.toLowerCase().includes(curriculum.toLowerCase()) || v.board === 'All';
      const matchCls = classFilter === 'All Classes' || v.classLevel === classFilter;
      const matchSub = subjectFilter === 'All Subjects' || v.subject === subjectFilter;
      const matchChap = chapterFilter === 'All Chapters' || v.chapter === chapterFilter;
      return matchCur && matchCls && matchSub && matchChap;
    });
    return Array.from(new Set(scoped.map((v) => v.topic).filter(Boolean)));
  }, [videos, curriculum, classFilter, subjectFilter, chapterFilter]);

  const filteredVideos = videos.filter((v) => {
    const matchCur = curriculum === 'All' || v.board.toLowerCase().includes(curriculum.toLowerCase()) || v.board === 'All';
    const matchCls = classFilter === 'All Classes' || v.classLevel === classFilter;
    const matchSub = subjectFilter === 'All Subjects' || v.subject === subjectFilter;
    const matchChap = chapterFilter === 'All Chapters' || v.chapter === chapterFilter;
    const matchTopic = topicFilter === 'All Topics' || v.topic === topicFilter;
    const q = search.toLowerCase();
    const matchQ =
      v.title.toLowerCase().includes(q) ||
      v.teacherName.toLowerCase().includes(q) ||
      v.chapter.toLowerCase().includes(q) ||
      v.topic.toLowerCase().includes(q);
    return matchCur && matchCls && matchSub && matchChap && matchTopic && matchQ;
  });

  const openPlayer = (id: string) => {
    setActiveVideoId(id);
    setViewTab('player');
    setPracticeAnswer(null);
    setIsPlaying(false);
  };

  const persistProgress = async (
    videoId: string,
    patch: { progressPct?: number; bookmarked?: boolean; notes?: string }
  ) => {
    const res = await saveVideoProgressApi({ videoId, ...patch });
    setVideos((prev) =>
      prev.map((v) =>
        v.videoId === videoId
          ? {
              ...v,
              progressPct: res.progress.progressPct,
              bookmarked: res.progress.bookmarked,
              studentNotes: res.progress.notes,
            }
          : v
      )
    );
    return res.progress;
  };

  const avgCompletion = videos.length
    ? Math.round(videos.reduce((acc, v) => acc + (v.progressPct || 0), 0) / videos.length)
    : 0;

  const handleLoadAdaptiveRecs = async () => {
    setAiRecBusy(true);
    try {
      const weakTopics = Array.from(new Set(examSessions.flatMap((s) => s.weakTopics || [])));
      const summary = videos.map((v) => ({
        title: `${v.subject}: ${v.title}`,
        progressPct: v.progressPct || 0,
      }));
      const recs = await fetchAdaptiveRecommendations({
        studentName: currentUser?.displayName || 'ERI Scholar',
        curriculum: currentUser?.curriculum || curriculum,
        weakTopics: weakTopics.length > 0 ? weakTopics : ['Chemical Bonding', 'Cardiac Cycle'],
        videoProgressSummary: summary,
      });
      setAiRecs(recs);
      showToast('Personalized study recommendations updated.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to generate adaptive plan.');
    } finally {
      setAiRecBusy(false);
    }
  };

  const handleUploadVideoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 500 * 1024 * 1024) {
      showToast('Video exceeds 500 MB streaming limit.');
      return;
    }
    setVideoUploadPct(1);
    try {
      const res = await uploadMediaWithProgressApi(file, {
        folder: 'videos',
        onProgress: (pct) => setVideoUploadPct(pct),
      });
      setNewVideoUrl(res.url);
      if (!newTitle.trim()) {
        setNewTitle(file.name.replace(/\.[^.]+$/, ''));
      }
      showToast('Video uploaded to ERI streaming vault.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Video upload failed.');
    } finally {
      setVideoUploadPct(null);
    }
  };

  const handleUploadThumbnailFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('Thumbnail image exceeds 5 MB limit.');
      return;
    }
    setThumbUploadPct(1);
    try {
      const res = await uploadMediaWithProgressApi(file, {
        folder: 'thumbnails',
        onProgress: (pct) => setThumbUploadPct(pct),
      });
      setNewThumbnailUrl(res.url);
      showToast('Thumbnail uploaded.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thumbnail upload failed.');
    } finally {
      setThumbUploadPct(null);
    }
  };

  const handleTogglePublish = async (video: VideoLectureV2Record) => {
    const nextStatus = video.publishStatus === 'published' ? 'draft' : 'published';
    try {
      const res = await updateVideoLectureApi(video.videoId, { publishStatus: nextStatus });
      setVideos((prev) => prev.map((v) => (v.videoId === video.videoId ? res.video : v)));
      showToast(nextStatus === 'published' ? 'Lecture published to student portal.' : 'Lecture moved to draft.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update publish status.');
    }
  };

  const handleAddLecture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      showToast('Enter video lecture title.');
      return;
    }
    setCreatingVideo(true);
    try {
      const res = await createVideoLectureApi({
        title: newTitle.trim(),
        subject: newSubject,
        classLevel: newClass,
        board: newBoard,
        chapter: newChapter.trim(),
        topic: newTopic.trim(),
        duration: newDuration.trim() || '25:00',
        videoUrl: newVideoUrl.trim(),
        thumbnailUrl: newThumbnailUrl.trim() || undefined,
        notesSummary: newSummary.trim() || `${newClass} ${newSubject} recorded classroom lecture.`,
        objectives: [newTopic.trim() || newChapter.trim() || `${newSubject} Core Concept Mastery`],
        publishStatus: newPublishStatus,
        accessMode: newAccessMode,
      });
      setVideos((prev) => [res.video, ...prev]);
      setNewTitle('');
      setNewChapter('');
      setNewTopic('');
      setNewVideoUrl('');
      setNewThumbnailUrl('');
      setNewSummary('');
      setNewPublishStatus('published');
      setNewAccessMode('enrolled');
      setShowAddModal(false);
      showToast(newPublishStatus === 'draft' ? 'Lecture saved as draft.' : 'Video lecture published to archive.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add video lecture.');
    } finally {
      setCreatingVideo(false);
    }
  };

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
              alt="Education Revolution Institute Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-sm leading-tight">ERI Video Lectures</p>
              <p className="text-[11px] text-light-primary-container/80">HD Recorded Studio</p>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {[
              { id: 'library', label: 'Video Lectures', icon: 'video_library' },
              { id: 'player', label: 'Watch & Practice', icon: 'play_circle' },
              { id: 'analytics', label: 'Learning Analytics', icon: 'insights' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setViewTab(item.id as VideoViewTab);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg font-label text-xs font-semibold cursor-pointer ${
                  viewTab === item.id
                    ? 'bg-light-secondary text-light-on-secondary'
                    : 'text-light-primary-container hover:bg-light-on-primary/10'
                }`}
              >
                <span className="material-symbols-outlined text-lg">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}

            <div className="pt-3 mt-3 border-t border-light-on-primary/15 space-y-1">
              <button
                type="button"
                onClick={() => navigate('science-lab')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-label text-xs text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">science</span>
                <span>Virtual Science Lab</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('library')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-label text-xs text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">menu_book</span>
                <span>Notes &amp; PDFs</span>
              </button>
              <button
                type="button"
                onClick={() => navigate(isStaff ? 'teacher' : 'student')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-label text-xs text-light-primary-container hover:bg-light-on-primary/10 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">school</span>
                <span>{isStaff ? 'Teacher Portal' : 'Student Portal'}</span>
              </button>
            </div>
          </nav>
        </div>

        <div className="p-4 border-t border-light-on-primary/15">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="w-full py-2 rounded-lg bg-light-on-primary/10 hover:bg-light-on-primary/20 text-xs font-label font-semibold cursor-pointer"
          >
            Back to Public Site
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="lg:hidden p-2 rounded-md border border-light-outline-variant text-light-primary cursor-pointer"
              aria-label="Toggle video sidebar"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
            <div>
              <h1 className="font-display text-lg text-light-primary">
                {viewTab === 'library'
                  ? 'ERI Video Lectures Dashboard'
                  : viewTab === 'player'
                  ? 'Interactive Video Player & Practice'
                  : 'Student Video Learning Analytics'}
              </h1>
              <p className="text-xs text-light-on-surface-variant">
                Classes 4–12 CBSE &amp; IGCSE • Recorded Smart Classroom Archive ({videos.length} Lectures)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isStaff && (
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="px-3 py-1.5 rounded-lg bg-light-primary text-light-on-primary text-xs font-label font-semibold cursor-pointer inline-flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-base">video_call</span>
                <span>Publish Lecture</span>
              </button>
            )}
            <div className="flex gap-1 bg-light-surface-container p-1 rounded-lg">
              {(['All', 'CBSE', 'IGCSE'] as const).map((cur) => (
                <button
                  key={cur}
                  type="button"
                  onClick={() => setCurriculum(cur)}
                  className={`px-2.5 py-1 rounded-md font-label text-xs font-semibold cursor-pointer ${
                    curriculum === cur ? 'bg-light-primary text-light-on-primary' : 'text-light-on-surface-variant'
                  }`}
                >
                  {cur === 'All' ? 'All Tracks' : cur}
                </button>
              ))}
            </div>
          </div>
        </header>

        <main className="p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {viewTab === 'library' && (
            <>
              {/* Continue Watching + Overall Progress */}
              {videos[0] && (
                <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-8 rounded-xl bg-light-primary text-light-on-primary p-5 flex flex-col sm:flex-row gap-5 items-center">
                    <div className="relative w-full sm:w-56 h-36 rounded-lg overflow-hidden shrink-0 bg-dark-surface">
                      <SafeImage
                        src={videos[0].thumbnailUrl}
                        alt={videos[0].title}
                        className="w-full h-full object-cover opacity-85"
                        fallbackText="Video"
                      />
                      <button
                        type="button"
                        onClick={() => openPlayer(videos[0].videoId)}
                        className="absolute inset-0 m-auto w-12 h-12 rounded-full bg-light-surface-container-lowest text-light-primary flex items-center justify-center shadow-lg cursor-pointer"
                        aria-label="Resume video"
                      >
                        <span className="material-symbols-outlined text-2xl">play_arrow</span>
                      </button>
                    </div>
                    <div className="flex-1 space-y-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-light-on-primary/15 font-label text-[11px] font-semibold">
                        Featured Lecture • {videos[0].progressPct || 0}% Complete
                      </span>
                      <h2 className="font-display text-lg leading-snug">{videos[0].title}</h2>
                      <p className="text-xs text-light-primary-container">
                        {videos[0].teacherName} • {videos[0].classLevel} {videos[0].subject}
                      </p>
                      <div className="h-2 rounded-full bg-light-on-primary/20 overflow-hidden">
                        <div
                          className="h-full bg-dark-primary rounded-full"
                          style={{ width: `${videos[0].progressPct || 0}%` }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => openPlayer(videos[0].videoId)}
                        className="px-4 py-2 rounded-lg bg-light-surface-container-lowest text-light-primary font-label text-xs font-bold hover:bg-light-primary-container cursor-pointer"
                      >
                        Watch Lecture &amp; Practice
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-4 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4">
                    <div>
                      <p className="font-label text-xs text-light-on-surface-variant">Overall Learning Progress</p>
                      <p className="font-display text-3xl text-light-primary tabular-nums mt-1">{avgCompletion}%</p>
                      <p className="text-xs text-success font-semibold mt-0.5">
                        {videos.filter((v) => v.progressPct > 0).length} Watched • {videos.length} Total Lectures
                      </p>
                    </div>
                    <div className="h-2.5 rounded-full bg-light-surface-container overflow-hidden">
                      <div className="h-full bg-success rounded-full" style={{ width: `${avgCompletion}%` }} />
                    </div>
                    <button
                      type="button"
                      onClick={() => setViewTab('analytics')}
                      className="w-full py-2 rounded-lg border border-light-outline-variant font-label text-xs font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                    >
                      View Detailed Video Analytics &amp; Study Plan →
                    </button>
                  </div>
                </section>
              )}

              {/* Hierarchical Cascading Filter Bar: Class -> Subject -> Chapter -> Topic -> Video */}
              <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search lecture, chapter, topic..."
                  className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                />
                <select
                  value={classFilter}
                  onChange={(e) => {
                    setClassFilter(e.target.value);
                    setSubjectFilter('All Subjects');
                    setChapterFilter('All Chapters');
                    setTopicFilter('All Topics');
                  }}
                  className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
                >
                  <option>All Classes</option>
                  {classOptions.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
                <select
                  value={subjectFilter}
                  onChange={(e) => {
                    setSubjectFilter(e.target.value);
                    setChapterFilter('All Chapters');
                    setTopicFilter('All Topics');
                  }}
                  className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
                >
                  <option>All Subjects</option>
                  {subjectOptions.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
                <select
                  value={chapterFilter}
                  onChange={(e) => {
                    setChapterFilter(e.target.value);
                    setTopicFilter('All Topics');
                  }}
                  className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
                >
                  <option>All Chapters</option>
                  {chapters.map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
                <select
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
                >
                  <option>All Topics</option>
                  {topics.map((tp) => (
                    <option key={tp} value={tp}>
                      {tp}
                    </option>
                  ))}
                </select>
              </section>

              {loading && videos.length === 0 ? (
                <div className="p-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center text-xs text-light-on-surface-variant">
                  Loading video lectures archive...
                </div>
              ) : filteredVideos.length === 0 ? (
                <div className="p-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center text-xs text-light-on-surface-variant">
                  No video lectures match the selected filters.
                </div>
              ) : (
                <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredVideos.map((v) => (
                    <article
                      key={v.videoId}
                      className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 overflow-hidden flex flex-col justify-between shadow-xs"
                    >
                      <div>
                        <div className="relative h-44 bg-dark-surface">
                          <SafeImage
                            src={v.thumbnailUrl}
                            alt={v.title}
                            className="w-full h-full object-cover opacity-85"
                            fallbackText={v.subject}
                          />
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white font-mono text-[11px]">
                            {v.duration}
                          </span>
                          <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-light-primary text-light-on-primary font-label text-[10px] font-semibold">
                            {v.classLevel} • {v.subject}
                          </span>
                          <button
                            type="button"
                            onClick={() => void persistProgress(v.videoId, { bookmarked: !v.bookmarked })}
                            className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
                            title={v.bookmarked ? 'Remove bookmark' : 'Bookmark lecture'}
                          >
                            <span className="material-symbols-outlined text-base">
                              {v.bookmarked ? 'bookmark' : 'bookmark_border'}
                            </span>
                          </button>
                        </div>
                        <div className="p-4 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {v.publishStatus === 'draft' && (
                              <span className="px-2 py-0.5 rounded bg-warning-container text-on-warning-container font-label text-[10px] font-bold">
                                Draft
                              </span>
                            )}
                            {v.accessMode === 'free' && (
                              <span className="px-2 py-0.5 rounded bg-success-container text-on-success-container font-label text-[10px] font-bold">
                                Free Access
                              </span>
                            )}
                            {v.accessMode === 'paid' && (
                              <span className="px-2 py-0.5 rounded bg-light-tertiary-container text-light-on-tertiary-container font-label text-[10px] font-bold">
                                Paid Only
                              </span>
                            )}
                          </div>
                          <h3 className="font-title text-sm font-bold text-light-primary leading-snug">{v.title}</h3>
                          <p className="text-xs text-light-on-surface-variant">
                            {v.teacherName} • {v.chapter || 'Core Unit'}{v.topic ? ` • ${v.topic}` : ''}
                          </p>
                          <div className="space-y-1 pt-1">
                            <div className="flex justify-between text-[11px] font-mono">
                              <span>{v.progressPct === 100 ? 'Completed' : 'Watched'}</span>
                              <span>{v.progressPct}%</span>
                            </div>
                            <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                              <div
                                className={`h-full rounded-full ${v.progressPct === 100 ? 'bg-success' : 'bg-light-secondary'}`}
                                style={{ width: `${v.progressPct}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="p-4 pt-0 flex gap-2">
                        <button
                          type="button"
                          onClick={() => openPlayer(v.videoId)}
                          className="flex-1 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
                        >
                          Watch &amp; Practice
                        </button>
                        {isStaff && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleTogglePublish(v)}
                              title={v.publishStatus === 'published' ? 'Move to Draft' : 'Publish Lecture'}
                              className="px-2.5 py-2 rounded-lg border border-light-outline-variant text-light-primary hover:bg-light-surface-container font-label text-[11px] font-semibold cursor-pointer"
                            >
                              {v.publishStatus === 'published' ? 'Draft' : 'Publish'}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteVideoLectureApi(v.videoId);
                                setVideos((prev) => prev.filter((item) => item.videoId !== v.videoId));
                                showToast('Lecture archived.');
                              }}
                              title="Archive lecture"
                              className="px-2.5 py-2 rounded-lg border border-light-error/30 text-light-error hover:bg-light-error-container cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-base">delete</span>
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  ))}
                </section>
              )}
            </>
          )}

          {viewTab === 'player' && activeVideo && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-8 space-y-4">
                <div className="rounded-2xl bg-dark-surface overflow-hidden border border-light-outline-variant/40">
                  {activeVideo.videoUrl &&
                  (activeVideo.videoUrl.startsWith('/api/media/') ||
                    /\.(mp4|webm|mov|ogg)(\?.*)?$/i.test(activeVideo.videoUrl)) ? (
                    <div>
                      <video
                        ref={videoRef}
                        controls
                        src={activeVideo.videoUrl}
                        poster={activeVideo.thumbnailUrl}
                        onPlay={() => {
                          setIsPlaying(true);
                          if (activeVideo.progressPct < 50) {
                            void persistProgress(activeVideo.videoId, { progressPct: 50 });
                          }
                        }}
                        onPause={() => setIsPlaying(false)}
                        onEnded={() => void persistProgress(activeVideo.videoId, { progressPct: 100 })}
                        className="w-full h-72 sm:h-96 bg-black object-contain"
                      />
                      <div className="bg-black/85 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-white text-xs">
                        <span className="font-mono">
                          Stream Speed: {playbackSpeed} • {activeVideo.duration}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {['0.75x', '1.0x', '1.25x', '1.5x', '2.0x'].map((spd) => (
                            <button
                              key={spd}
                              type="button"
                              onClick={() => setPlaybackSpeed(spd)}
                              className={`px-2 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                                playbackSpeed === spd ? 'bg-light-secondary' : 'bg-white/15'
                              }`}
                            >
                              {spd}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="relative h-72 sm:h-96 flex items-center justify-center">
                      <SafeImage
                        src={activeVideo.thumbnailUrl}
                        alt={activeVideo.title}
                        className="w-full h-full object-cover opacity-70"
                        fallbackText="HD Lecture Stream"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const nextPlay = !isPlaying;
                          setIsPlaying(nextPlay);
                          if (nextPlay && activeVideo.progressPct < 50) {
                            void persistProgress(activeVideo.videoId, { progressPct: 50 });
                          }
                        }}
                        className="absolute w-16 h-16 rounded-full bg-light-primary/90 text-light-on-primary flex items-center justify-center shadow-xl hover:scale-105 transition-transform cursor-pointer"
                        aria-label={isPlaying ? 'Pause' : 'Play'}
                      >
                        <span className="material-symbols-outlined text-4xl">
                          {isPlaying ? 'pause' : 'play_arrow'}
                        </span>
                      </button>
                      <div className="absolute bottom-3 left-3 right-3 bg-black/75 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-white text-xs">
                        <span className="font-mono">
                          {isPlaying ? 'Playing' : 'Paused'} • {activeVideo.duration} • {activeVideo.progressPct}%
                        </span>
                        <div className="flex items-center gap-1.5">
                          {activeVideo.videoUrl && (
                            <a
                              href={activeVideo.videoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2 py-0.5 rounded bg-light-secondary text-white font-semibold"
                            >
                              Open Stream ↗
                            </a>
                          )}
                          {['0.75x', '1.0x', '1.5x', '2.0x'].map((spd) => (
                            <button
                              key={spd}
                              type="button"
                              onClick={() => setPlaybackSpeed(spd)}
                              className={`px-2 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                                playbackSpeed === spd ? 'bg-light-secondary' : 'bg-white/15'
                              }`}
                            >
                              {spd}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-lg text-light-primary">{activeVideo.title}</h2>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await persistProgress(activeVideo.videoId, {
                            progressPct: 100,
                            notes: practiceNotes,
                          });
                          showToast('Lecture marked 100% completed.');
                        }}
                        className="px-3 py-1 rounded-md bg-success text-on-success text-xs font-semibold cursor-pointer"
                      >
                        Mark Complete (100%)
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewTab('library')}
                        className="text-xs font-label font-semibold text-light-secondary hover:underline cursor-pointer"
                      >
                        ← All Lectures
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-light-on-surface-variant">
                    {activeVideo.teacherName} • {activeVideo.classLevel} • {activeVideo.chapter} • Progress:{' '}
                    <strong>{activeVideo.progressPct}%</strong>
                  </p>
                  <div className="p-3.5 rounded-lg bg-light-surface-container-low text-xs space-y-1.5">
                    <p className="font-bold text-light-primary">Key Lecture Summary</p>
                    <p className="text-light-on-surface">{activeVideo.notesSummary}</p>
                    {activeVideo.objectives.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5 text-light-on-surface-variant pt-1">
                        {activeVideo.objectives.map((o) => (
                          <li key={o}>{o}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>

              {/* Right Practice Checkpoint */}
              <aside className="lg:col-span-4 space-y-4">
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                  <h3 className="font-title text-sm font-bold text-light-primary">Post-Lecture Practice Checkpoint</h3>
                  <p className="text-xs text-light-on-surface">
                    Verify concept mastery for <strong>{activeVideo.chapter || activeVideo.subject}</strong>:
                  </p>
                  <div className="space-y-2 text-xs">
                    {[
                      'Concept verified with numerical / structural proof',
                      'Requires 3D Visual Lab simulation follow-up',
                      'Schedule doubt slot with faculty',
                    ].map((opt, idx) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          setPracticeAnswer(idx);
                          void persistProgress(activeVideo.videoId, {
                            progressPct: Math.max(activeVideo.progressPct, 85),
                            notes: practiceNotes,
                          });
                          showToast('Practice checkpoint response saved.');
                        }}
                        className={`w-full text-left p-2.5 rounded-lg border cursor-pointer ${
                          practiceAnswer === idx
                            ? 'bg-success-container text-on-success-container border-success/40 font-semibold'
                            : 'bg-light-surface border-light-outline-variant'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                  <h3 className="font-title text-sm font-bold text-light-primary">Timestamped Revision Notes</h3>
                  <textarea
                    rows={4}
                    value={practiceNotes}
                    onChange={(e) => setPracticeNotes(e.target.value)}
                    placeholder="Add personal revision notes for this lecture..."
                    className="w-full p-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
                  />
                  <button
                    type="button"
                    disabled={savingNote}
                    onClick={async () => {
                      setSavingNote(true);
                      try {
                        await persistProgress(activeVideo.videoId, { notes: practiceNotes });
                        showToast('Revision notes persisted to your student profile.');
                      } finally {
                        setSavingNote(false);
                      }
                    }}
                    className="w-full py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {savingNote ? 'Saving Note...' : 'Save Revision Notes'}
                  </button>
                </div>
              </aside>
            </div>
          )}

          {viewTab === 'analytics' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Synced Lecture Progress</p>
                  <p className="font-display text-2xl text-light-primary tabular-nums mt-1">{avgCompletion}%</p>
                </div>
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Bookmarked Lectures</p>
                  <p className="font-display text-2xl text-success tabular-nums mt-1">
                    {videos.filter((v) => v.bookmarked).length}
                  </p>
                </div>
                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
                  <p className="font-label text-xs text-light-on-surface-variant">Completed CBT Attempts</p>
                  <p className="font-display text-2xl text-light-secondary tabular-nums mt-1">{examSessions.length}</p>
                </div>
              </div>

              <div className="rounded-xl bg-light-tertiary-container/35 border border-light-tertiary/30 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-title text-base font-bold text-light-primary">
                      Adaptive Learning Path Recommendations
                    </h2>
                    <p className="text-xs text-light-on-surface-variant">
                      Generates personalized focus topics from your watched lectures &amp; CBT performance.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={aiRecBusy}
                    onClick={handleLoadAdaptiveRecs}
                    className="px-4 py-2 rounded-lg bg-light-tertiary text-light-on-tertiary font-label text-xs font-bold disabled:opacity-60 cursor-pointer"
                  >
                    {aiRecBusy ? 'Analyzing Progress...' : 'Generate Study Plan'}
                  </button>
                </div>

                {aiRecs.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {aiRecs.map((rec, i) => (
                      <div key={i} className="p-3.5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-light-primary">{rec.topic}</span>
                          <span className="px-2 py-0.5 rounded-full bg-light-tertiary-container text-light-on-tertiary-container text-[10px] font-bold uppercase">
                            {rec.priority}
                          </span>
                        </div>
                        <p className="text-light-on-surface-variant">{rec.reason}</p>
                        <p className="font-semibold text-light-secondary">{rec.nextAction}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
                <h2 className="font-title text-base font-bold text-light-primary">Subject-Wise Completion Breakdown</h2>
                {videos.map((v) => (
                  <div key={v.videoId} className="space-y-1">
                    <div className="flex justify-between text-xs font-semibold">
                      <span>
                        {v.subject}: {v.title}
                      </span>
                      <span className="font-mono">{v.progressPct}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-light-surface-container overflow-hidden">
                      <div className="h-full bg-light-primary rounded-full" style={{ width: `${v.progressPct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Add Video Lecture Modal (Staff/Admin) */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg text-light-primary">Publish Video Lecture</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <form onSubmit={handleAddLecture} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Lecture Title</label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Hybridization, VSEPR & Molecular Geometry"
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={newClass}
                  onChange={(e) => setNewClass(e.target.value)}
                  className="h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>Class 12</option>
                  <option>Class 11</option>
                  <option>Class 10</option>
                  <option>Class 8</option>
                  <option>IGCSE 10</option>
                </select>
                <select
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  className="h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>Biology</option>
                  <option>Chemistry</option>
                  <option>Physics</option>
                  <option>Mathematics</option>
                  <option>Science</option>
                </select>
                <select
                  value={newBoard}
                  onChange={(e) => setNewBoard(e.target.value)}
                  className="h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>CBSE</option>
                  <option>BSEB</option>
                  <option>ICSE</option>
                  <option>IGCSE</option>
                  <option>All</option>
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={newChapter}
                  onChange={(e) => setNewChapter(e.target.value)}
                  placeholder="Chapter name..."
                  className="h-9 px-3 rounded-lg border border-light-outline-variant"
                />
                <input
                  type="text"
                  value={newTopic}
                  onChange={(e) => setNewTopic(e.target.value)}
                  placeholder="Topic (e.g., VSEPR)"
                  className="h-9 px-3 rounded-lg border border-light-outline-variant"
                />
                <input
                  type="text"
                  value={newDuration}
                  onChange={(e) => setNewDuration(e.target.value)}
                  placeholder="Duration (32:10)"
                  className="h-9 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Publish Status</label>
                  <select
                    value={newPublishStatus}
                    onChange={(e) => setNewPublishStatus(e.target.value as 'published' | 'draft')}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="published">Published (Visible)</option>
                    <option value="draft">Draft (Staff Only)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Visibility Access</label>
                  <select
                    value={newAccessMode}
                    onChange={(e) => setNewAccessMode(e.target.value as 'enrolled' | 'free' | 'paid')}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="enrolled">Enrolled Students</option>
                    <option value="free">Free (All Signed-In)</option>
                    <option value="paid">Paid Fee Only</option>
                  </select>
                </div>
              </div>
              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 space-y-2">
                <div>
                  <label className="block font-semibold mb-1">Upload Video File (.mp4, .webm, .mov ≤ 500 MB)</label>
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    onChange={handleUploadVideoFile}
                    className="w-full text-[11px]"
                  />
                  {videoUploadPct !== null && (
                    <div className="mt-1.5 space-y-1">
                      <div className="flex justify-between font-mono text-[10px]">
                        <span>Uploading video stream...</span>
                        <span>{videoUploadPct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                        <div className="h-full bg-light-primary transition-all" style={{ width: `${videoUploadPct}%` }} />
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block font-semibold mb-1">Upload Thumbnail (.jpg, .png, .webp ≤ 5 MB)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleUploadThumbnailFile}
                    className="w-full text-[11px]"
                  />
                  {thumbUploadPct !== null && (
                    <div className="mt-1.5 space-y-1">
                      <div className="flex justify-between font-mono text-[10px]">
                        <span>Uploading thumbnail...</span>
                        <span>{thumbUploadPct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                        <div className="h-full bg-light-secondary transition-all" style={{ width: `${thumbUploadPct}%` }} />
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Video URL (Uploaded /api/media/... or HTTPS link)</label>
                <input
                  type="text"
                  value={newVideoUrl}
                  onChange={(e) => setNewVideoUrl(e.target.value)}
                  placeholder="/api/media/videos/... or https://..."
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Summary Notes</label>
                <textarea
                  rows={2}
                  value={newSummary}
                  onChange={(e) => setNewSummary(e.target.value)}
                  placeholder="Key formulas, derivations, and exam points..."
                  className="w-full p-2.5 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingVideo || videoUploadPct !== null || thumbUploadPct !== null}
                  className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {creatingVideo ? 'Publishing...' : 'Publish Lecture'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
