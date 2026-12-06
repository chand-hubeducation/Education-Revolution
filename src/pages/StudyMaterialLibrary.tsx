import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  createStudyMaterialApi,
  deleteStudyMaterialApi,
  fetchStudyMaterialsApi,
} from '../services/apiService';
import { StudyMaterialV2Record } from '../types';

export const StudyMaterialLibrary: React.FC = () => {
  const { navigate, currentUser, showToast } = useApp();
  const isStaff =
    currentUser?.role === 'teacher' ||
    currentUser?.role === 'admin' ||
    currentUser?.role === 'branch_manager';

  const [materials, setMaterials] = useState<StudyMaterialV2Record[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('All Classes');
  const [subjectFilter, setSubjectFilter] = useState('All Subjects');
  const [typeFilter, setTypeFilter] = useState('All Types');
  const [sortBy, setSortBy] = useState<'Newest' | 'Title'>('Newest');
  const [previewItem, setPreviewItem] = useState<StudyMaterialV2Record | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);

  const [upTitle, setUpTitle] = useState('');
  const [upClass, setUpClass] = useState('Class 12');
  const [upSubject, setUpSubject] = useState('Biology');
  const [upChapter, setUpChapter] = useState('');
  const [upType, setUpType] = useState<'PDF Notes' | 'JPG Diagram' | 'Worksheet'>('PDF Notes');
  const [upPreviewText, setUpPreviewText] = useState('');
  const [upFileUrl, setUpFileUrl] = useState('');
  const [upFileDataUrl, setUpFileDataUrl] = useState<string | null>(null);
  const [upFileMime, setUpFileMime] = useState<string | null>(null);
  const [upFileSizeLabel, setUpFileSizeLabel] = useState('1.4 MB');
  const [upUploading, setUpUploading] = useState(false);

  const loadMaterials = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const res = await fetchStudyMaterialsApi();
      setMaterials(res.materials || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load study materials.');
    } finally {
      setLoading(false);
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    void loadMaterials();
  }, [loadMaterials]);

  const filtered = materials
    .filter((m) => {
      const q = search.toLowerCase();
      const matchQ =
        m.title.toLowerCase().includes(q) ||
        m.subject.toLowerCase().includes(q) ||
        m.chapter.toLowerCase().includes(q) ||
        m.teacherName.toLowerCase().includes(q);
      const matchC = classFilter === 'All Classes' || m.classLevel === classFilter;
      const matchS = subjectFilter === 'All Subjects' || m.subject === subjectFilter;
      const matchT = typeFilter === 'All Types' || m.materialType === typeFilter;
      return matchQ && matchC && matchS && matchT;
    })
    .sort((a, b) => (sortBy === 'Title' ? a.title.localeCompare(b.title) : 0));

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1.8 * 1024 * 1024) {
      showToast('File size exceeds 1.8 MB limit for direct database attachment. Use an HTTPS URL for larger PDFs.');
      return;
    }
    const sizeKb = Math.max(1, Math.round(file.size / 1024));
    setUpFileSizeLabel(sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`);
    setUpFileMime(file.type || (file.name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'));
    if (!upTitle.trim()) {
      setUpTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    const reader = new FileReader();
    reader.onload = () => {
      setUpFileDataUrl(String(reader.result || ''));
    };
    reader.readAsDataURL(file);
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!upTitle.trim()) {
      showToast('Enter resource title before uploading.');
      return;
    }
    setUpUploading(true);
    try {
      const res = await createStudyMaterialApi({
        title: upTitle.trim(),
        classLevel: upClass,
        subject: upSubject,
        chapter: upChapter.trim(),
        materialType: upType,
        fileUrl: upFileUrl.trim(),
        fileDataUrl: upFileDataUrl,
        mimeType: upFileMime,
        fileSizeLabel: upFileSizeLabel,
        pagesLabel: upType === 'JPG Diagram' ? 'Diagram Plate' : '16 Pages',
        previewText:
          upPreviewText.trim() ||
          `Faculty-uploaded ${upType} for ${upClass} ${upSubject}. Includes exam highlights and board diagrams.`,
      });
      setMaterials((prev) => [res.material, ...prev]);
      setUpTitle('');
      setUpChapter('');
      setUpPreviewText('');
      setUpFileUrl('');
      setUpFileDataUrl(null);
      setUpFileMime(null);
      setShowUploadModal(false);
      showToast('Study material published to institute library.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUpUploading(false);
    }
  };

  const triggerDownload = (item: StudyMaterialV2Record) => {
    const safeSlug = item.title.replace(/[^a-z0-9]+/gi, '_').slice(0, 60);
    if (item.fileDataUrl) {
      const ext = item.mimeType?.includes('pdf') ? 'pdf' : item.mimeType?.includes('png') ? 'png' : 'jpg';
      const a = document.createElement('a');
      a.href = item.fileDataUrl;
      a.download = `${safeSlug}.${ext}`;
      a.click();
      showToast(`Downloading "${item.title}"...`);
      return;
    }
    if (item.fileUrl) {
      const a = document.createElement('a');
      a.href = item.fileUrl;
      a.download = safeSlug;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
      showToast(`Opening "${item.title}"...`);
      return;
    }
    const content = [
      `EDUCATION REVOLUTION INSTITUTE — STUDY MATERIAL`,
      `Title: ${item.title}`,
      `Class & Subject: ${item.classLevel} • ${item.subject} (${item.board})`,
      `Chapter: ${item.chapter || 'Core Syllabus'}`,
      `Prepared By: ${item.teacherName}`,
      ``,
      item.previewText || 'Faculty study notes and key highlights.',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}_ERI_Notes.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded "${item.title}" study sheet.`);
  };

  return (
    <div className="min-h-screen bg-light-background text-light-on-background">
      <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <SafeImage
              src={IMAGES.logo}
              alt="ERI Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <h1 className="font-display text-base sm:text-lg text-light-primary leading-tight">
                Study Material &amp; Notes Library
              </h1>
              <p className="text-[11px] text-light-on-surface-variant">
                PDF Notes, Diagram Plates &amp; Practice Worksheets ({filtered.length} Resources)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isStaff && (
              <button
                type="button"
                onClick={() => setShowUploadModal(true)}
                className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">upload_file</span>
                <span>Upload PDF / JPG</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate(isStaff ? 'teacher' : 'student')}
              className="px-3 py-2 rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary cursor-pointer"
            >
              {isStaff ? 'Teacher Portal' : 'Student Portal'}
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Filter Bar */}
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes, topics, faculty..."
            className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
          />
          <select
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
          >
            <option>All Classes</option>
            <option>Class 12</option>
            <option>Class 11</option>
            <option>Class 10</option>
            <option>Class 8</option>
            <option>IGCSE 10</option>
          </select>
          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
          >
            <option>All Subjects</option>
            <option>Biology</option>
            <option>Chemistry</option>
            <option>Physics</option>
            <option>Mathematics</option>
            <option>Science</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
          >
            <option>All Types</option>
            <option>PDF Notes</option>
            <option>JPG Diagram</option>
            <option>Worksheet</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'Newest' | 'Title')}
            className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
          >
            <option value="Newest">Sort: Newest First</option>
            <option value="Title">Sort: Alphabetical</option>
          </select>
        </section>

        {loading && materials.length === 0 ? (
          <div className="p-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center text-xs text-light-on-surface-variant">
            Loading verified study materials...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center text-xs text-light-on-surface-variant">
            No study materials match the selected filters.
          </div>
        ) : (
          <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((item) => (
              <article
                key={item.materialId}
                className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 shadow-xs"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-label text-[11px] font-semibold ${
                        item.materialType === 'PDF Notes'
                          ? 'bg-light-primary-container text-light-on-primary-container'
                          : item.materialType === 'JPG Diagram'
                          ? 'bg-light-tertiary-container text-light-on-tertiary-container'
                          : 'bg-success-container text-on-success-container'
                      }`}
                    >
                      {item.materialType}
                    </span>
                    <span className="font-mono text-[11px] text-light-outline">
                      {item.fileSizeLabel} • {item.pagesLabel}
                    </span>
                  </div>
                  <h2 className="font-title text-base font-bold text-light-primary">{item.title}</h2>
                  <p className="text-xs text-light-on-surface-variant line-clamp-2">{item.previewText}</p>
                  <div className="flex items-center justify-between text-[11px] text-light-on-surface-variant pt-1">
                    <span>
                      {item.classLevel} • {item.subject}
                    </span>
                    <span>{item.teacherName}</span>
                  </div>
                </div>

                <div className="flex gap-2 pt-3 border-t border-light-outline-variant/40">
                  <button
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    className="flex-1 py-2 rounded-lg border border-light-outline-variant font-label text-xs font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerDownload(item)}
                    className="flex-1 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
                  >
                    Download
                  </button>
                  {isStaff && (
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteStudyMaterialApi(item.materialId);
                        setMaterials((prev) => prev.filter((m) => m.materialId !== item.materialId));
                        showToast('Study material archived.');
                      }}
                      title="Archive resource"
                      className="px-2.5 py-2 rounded-lg border border-light-error/30 text-light-error hover:bg-light-error-container cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-base">delete</span>
                    </button>
                  )}
                </div>
              </article>
            ))}
          </section>
        )}
      </main>

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="font-label text-xs font-semibold text-light-secondary">
                  {previewItem.classLevel} • {previewItem.subject} • {previewItem.materialType}
                </span>
                <h3 className="font-display text-lg text-light-primary mt-0.5">{previewItem.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            {(previewItem.fileDataUrl?.startsWith('data:image/') ||
              /\.(png|jpe?g|webp)$/i.test(previewItem.fileUrl)) && (
              <div className="rounded-xl overflow-hidden border border-light-outline-variant/50 bg-light-surface-container-low">
                <SafeImage
                  src={previewItem.fileDataUrl || previewItem.fileUrl}
                  alt={previewItem.title}
                  className="w-full max-h-80 object-contain"
                  fallbackText="Diagram Preview"
                />
              </div>
            )}
            {previewItem.fileDataUrl?.startsWith('data:application/pdf') && (
              <iframe
                src={previewItem.fileDataUrl}
                title={previewItem.title}
                className="w-full h-80 rounded-xl border border-light-outline-variant/50"
              />
            )}
            <div className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant/50 text-xs space-y-2">
              <p className="font-mono text-light-outline">
                Prepared by {previewItem.teacherName} • {previewItem.createdAt.slice(0, 10)} • Board: {previewItem.board}
              </p>
              <p className="text-sm text-light-on-surface leading-relaxed">{previewItem.previewText}</p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerDownload(previewItem);
                  setPreviewItem(null);
                }}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
              >
                Download Resource
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload Modal */}
      {showUploadModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg text-light-primary">Upload Study Material</h3>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <form onSubmit={handleUpload} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Material Title</label>
                <input
                  type="text"
                  value={upTitle}
                  onChange={(e) => setUpTitle(e.target.value)}
                  placeholder="e.g., Ch. 6: Electrochemistry Quick Formula PDF"
                  className="w-full h-10 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={upClass}
                  onChange={(e) => setUpClass(e.target.value)}
                  className="h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>Class 12</option>
                  <option>Class 11</option>
                  <option>Class 10</option>
                  <option>Class 8</option>
                  <option>IGCSE 10</option>
                </select>
                <select
                  value={upSubject}
                  onChange={(e) => setUpSubject(e.target.value)}
                  className="h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>Biology</option>
                  <option>Chemistry</option>
                  <option>Physics</option>
                  <option>Mathematics</option>
                  <option>Science</option>
                </select>
                <select
                  value={upType}
                  onChange={(e) => setUpType(e.target.value as 'PDF Notes' | 'JPG Diagram' | 'Worksheet')}
                  className="h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option>PDF Notes</option>
                  <option>JPG Diagram</option>
                  <option>Worksheet</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Chapter / Unit</label>
                  <input
                    type="text"
                    value={upChapter}
                    onChange={(e) => setUpChapter(e.target.value)}
                    placeholder="e.g., Molecular Inheritance"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Attach File (PDF / Image ≤ 1.8MB)</label>
                  <input
                    type="file"
                    accept="application/pdf,image/png,image/jpeg,image/webp"
                    onChange={handleFilePick}
                    className="w-full text-[11px]"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Or External Document URL (Optional)</label>
                <input
                  type="url"
                  value={upFileUrl}
                  onChange={(e) => setUpFileUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Summary / Key Highlights</label>
                <textarea
                  rows={3}
                  value={upPreviewText}
                  onChange={(e) => setUpPreviewText(e.target.value)}
                  placeholder="Write summary notes or formula highlights..."
                  className="w-full p-2.5 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="px-4 py-2 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={upUploading}
                  className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {upUploading ? 'Uploading...' : 'Publish Material'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
