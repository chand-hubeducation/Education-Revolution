import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAdminOrManagerRole } from '../services/authService';
import {
  createStudyMaterialApi,
  deleteStudyMaterialApi,
  downloadStudyMaterialBlobApi,
  fetchMaterialStorageStatusApi,
  fetchStudyMaterialsApi,
  restoreStudyMaterialApi,
  updateStudyMaterialApi,
  uploadMediaWithProgressApi,
} from '../services/apiService';
import { BranchId, StudyMaterialV2Record } from '../types';
import {
  canActorManageMaterial,
  formatFileSizeLabel,
  isSafeMaterialUrl,
  isSafeThumbnailUrl,
  MAX_PDF_UPLOAD_BYTES,
  MAX_THUMBNAIL_UPLOAD_BYTES,
  MaterialStorageStatus,
  sanitizeDownloadFilename,
} from '../../shared/notesUtils';

type MaterialStatusTab = 'active' | 'published' | 'draft' | 'archived';

const BRANCH_LABELS: Record<string, string> = {
  all: 'All Branches',
  sobhan: 'Sobhan',
  allalpatti: 'Allalpatti',
  'online-global': 'Online Global',
};

const BASE_CLASSES = ['Class 12', 'Class 11', 'Class 10', 'Class 9', 'Class 8', 'IGCSE 10'];
const BASE_BOARDS = ['CBSE', 'BSEB', 'ICSE', 'IGCSE'];
const BASE_SUBJECTS = ['Biology', 'Chemistry', 'Physics', 'Mathematics', 'Science'];

export const StudyMaterialLibrary: React.FC = () => {
  const { navigate, currentUser, showToast } = useApp();

  const isStaff =
    currentUser?.role === 'teacher' ||
    isAdminOrManagerRole(currentUser?.role);

  const isGlobalAdmin =
    currentUser?.role === 'super_admin' ||
    (currentUser?.role === 'admin' && currentUser?.branchScope === 'all');

  const canManageMaterials =
    isAdminOrManagerRole(currentUser?.role) ||
    (currentUser?.role === 'teacher' && (currentUser?.permissions?.includes('manage_materials') ?? false));

  const canManageMaterialItem = useCallback(
    (item: StudyMaterialV2Record): boolean => {
      if (!currentUser || !canManageMaterials) return false;
      return canActorManageMaterial(
        {
          uid: currentUser.uid,
          role: currentUser.role,
          branchId: currentUser.branchId,
          branchScope: currentUser.branchScope || (isGlobalAdmin ? 'all' : currentUser.branchId),
        },
        {
          branchId: item.branchId,
          teacherUid: item.teacherUid,
        }
      );
    },
    [currentUser, canManageMaterials, isGlobalAdmin]
  );

  const [materials, setMaterials] = useState<StudyMaterialV2Record[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [storageStatus, setStorageStatus] = useState<MaterialStorageStatus | null>(null);

  const [statusTab, setStatusTab] = useState<MaterialStatusTab>('active');
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('All Classes');
  const [boardFilter, setBoardFilter] = useState('All Boards');
  const [subjectFilter, setSubjectFilter] = useState('All Subjects');
  const [chapterFilter, setChapterFilter] = useState('All Chapters');
  const [topicFilter, setTopicFilter] = useState('All Topics');
  const [typeFilter, setTypeFilter] = useState('All Types');
  const [sortBy, setSortBy] = useState<'Newest' | 'Title'>('Newest');

  // Preview Modal + Authenticated Blob Object URL
  const [previewItem, setPreviewItem] = useState<StudyMaterialV2Record | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // Unified Upload / Edit Modal
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [editingMaterialId, setEditingMaterialId] = useState<string | null>(null);
  const [upTitle, setUpTitle] = useState('');
  const [upClass, setUpClass] = useState('Class 12');
  const [upBoard, setUpBoard] = useState('CBSE');
  const [upSubject, setUpSubject] = useState('Biology');
  const [upBranchId, setUpBranchId] = useState<BranchId | 'all'>('all');
  const [upBatchId, setUpBatchId] = useState('all');
  const [upTeacherName, setUpTeacherName] = useState('');
  const [upChapter, setUpChapter] = useState('');
  const [upTopic, setUpTopic] = useState('');
  const [upType, setUpType] = useState<'PDF Notes' | 'JPG Diagram' | 'Worksheet'>('PDF Notes');
  const [upPublishStatus, setUpPublishStatus] = useState<'published' | 'draft'>('published');
  const [upAccessMode, setUpAccessMode] = useState<'enrolled' | 'free' | 'paid'>('enrolled');
  const [upPagesLabel, setUpPagesLabel] = useState('16 Pages');
  const [upPreviewText, setUpPreviewText] = useState('');
  const [upFileUrl, setUpFileUrl] = useState('');
  const [upThumbnailUrl, setUpThumbnailUrl] = useState('');
  const [upFileDataUrl, setUpFileDataUrl] = useState<string | null>(null);
  const [upFileMime, setUpFileMime] = useState<string | null>(null);
  const [upFileSizeLabel, setUpFileSizeLabel] = useState('—');
  const [upUploading, setUpUploading] = useState(false);
  const [upProgressPct, setUpProgressPct] = useState<number | null>(null);
  const [thumbProgressPct, setThumbProgressPct] = useState<number | null>(null);

  // Lifecycle Confirmation Modals
  const [archiveTarget, setArchiveTarget] = useState<StudyMaterialV2Record | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<StudyMaterialV2Record | null>(null);
  const [deletingPermanently, setDeletingPermanently] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [togglingStatusId, setTogglingStatusId] = useState<string | null>(null);

  const loadStorageStatus = useCallback(async () => {
    if (!currentUser || !canManageMaterials) {
      setStorageStatus(null);
      return;
    }
    try {
      const status = await fetchMaterialStorageStatusApi();
      setStorageStatus(status);
    } catch {
      // Do not block listing if storage status endpoint is momentarily unavailable
      setStorageStatus(null);
    }
  }, [currentUser?.uid, canManageMaterials]);

  const loadMaterials = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setLoadError(null);
    try {
      const filters: Parameters<typeof fetchStudyMaterialsApi>[0] = {};
      if (canManageMaterials) {
        if (statusTab === 'published' || statusTab === 'draft') {
          filters.publishStatus = statusTab;
        } else if (statusTab === 'archived') {
          filters.archivedOnly = true;
        }
      }
      const res = await fetchStudyMaterialsApi(filters);
      setMaterials(res.materials || []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load study materials.';
      setLoadError(msg);
      showToast(msg);
    } finally {
      setLoading(false);
    }
  }, [currentUser?.uid, canManageMaterials, statusTab, showToast]);

  useEffect(() => {
    void loadMaterials();
  }, [loadMaterials]);

  useEffect(() => {
    void loadStorageStatus();
  }, [loadStorageStatus]);

  // Authenticated blob loader for Preview Modal with strict object URL cleanup
  useEffect(() => {
    let cancelled = false;
    let activeObjectUrl: string | null = null;

    setPreviewBlobUrl(null);
    setPreviewMime(null);
    setPreviewError(null);

    if (!previewItem) {
      setPreviewLoading(false);
      return;
    }

    const usesProtectedApi =
      Boolean(previewItem.fileDataUrl) ||
      (previewItem.fileUrl && previewItem.fileUrl.startsWith('/api/media/'));

    if (!usesProtectedApi) {
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    downloadStudyMaterialBlobApi(previewItem.materialId, true)
      .then(({ blob, contentType }) => {
        if (cancelled) return;
        activeObjectUrl = URL.createObjectURL(blob);
        setPreviewBlobUrl(activeObjectUrl);
        setPreviewMime(contentType || previewItem.mimeType || null);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreviewError(err instanceof Error ? err.message : 'Unable to load file preview.');
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
      }
    };
  }, [previewItem?.materialId, previewItem?.fileUrl, previewItem?.fileDataUrl, previewItem?.mimeType]);

  const classOptions = useMemo(() => {
    const base = new Set(BASE_CLASSES);
    materials.forEach((m) => {
      if (m.classLevel) base.add(m.classLevel);
    });
    return Array.from(base);
  }, [materials]);

  const boardOptions = useMemo(() => {
    const base = new Set(BASE_BOARDS);
    materials.forEach((m) => {
      if (m.board) base.add(m.board);
    });
    return Array.from(base);
  }, [materials]);

  const subjectOptions = useMemo(() => {
    const scoped = materials.filter(
      (m) =>
        (classFilter === 'All Classes' || m.classLevel === classFilter) &&
        (boardFilter === 'All Boards' || (m.board || 'CBSE') === boardFilter)
    );
    const set = new Set<string>(scoped.map((m) => m.subject).filter(Boolean));
    if (set.size === 0) {
      BASE_SUBJECTS.forEach((s) => set.add(s));
    }
    return Array.from(set);
  }, [materials, classFilter, boardFilter]);

  const chapterOptions = useMemo(() => {
    const scoped = materials.filter(
      (m) =>
        (classFilter === 'All Classes' || m.classLevel === classFilter) &&
        (boardFilter === 'All Boards' || (m.board || 'CBSE') === boardFilter) &&
        (subjectFilter === 'All Subjects' || m.subject === subjectFilter)
    );
    return Array.from(new Set(scoped.map((m) => m.chapter).filter(Boolean)));
  }, [materials, classFilter, boardFilter, subjectFilter]);

  const topicOptions = useMemo(() => {
    const scoped = materials.filter(
      (m) =>
        (classFilter === 'All Classes' || m.classLevel === classFilter) &&
        (boardFilter === 'All Boards' || (m.board || 'CBSE') === boardFilter) &&
        (subjectFilter === 'All Subjects' || m.subject === subjectFilter) &&
        (chapterFilter === 'All Chapters' || m.chapter === chapterFilter)
    );
    return Array.from(new Set(scoped.map((m) => m.topic).filter(Boolean)));
  }, [materials, classFilter, boardFilter, subjectFilter, chapterFilter]);

  const hasActiveFilters =
    search.trim().length > 0 ||
    classFilter !== 'All Classes' ||
    boardFilter !== 'All Boards' ||
    subjectFilter !== 'All Subjects' ||
    chapterFilter !== 'All Chapters' ||
    topicFilter !== 'All Topics' ||
    typeFilter !== 'All Types';

  const clearFilters = () => {
    setSearch('');
    setClassFilter('All Classes');
    setBoardFilter('All Boards');
    setSubjectFilter('All Subjects');
    setChapterFilter('All Chapters');
    setTopicFilter('All Topics');
    setTypeFilter('All Types');
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return materials
      .filter((m) => {
        const matchQ =
          !q ||
          m.title.toLowerCase().includes(q) ||
          m.subject.toLowerCase().includes(q) ||
          m.chapter.toLowerCase().includes(q) ||
          (m.topic || '').toLowerCase().includes(q) ||
          (m.board || '').toLowerCase().includes(q) ||
          m.teacherName.toLowerCase().includes(q);
        const matchC = classFilter === 'All Classes' || m.classLevel === classFilter;
        const matchB = boardFilter === 'All Boards' || (m.board || 'CBSE') === boardFilter;
        const matchS = subjectFilter === 'All Subjects' || m.subject === subjectFilter;
        const matchCh = chapterFilter === 'All Chapters' || m.chapter === chapterFilter;
        const matchTp = topicFilter === 'All Topics' || m.topic === topicFilter;
        const matchT = typeFilter === 'All Types' || m.materialType === typeFilter;
        return matchQ && matchC && matchB && matchS && matchCh && matchTp && matchT;
      })
      .sort((a, b) =>
        sortBy === 'Title'
          ? a.title.localeCompare(b.title)
          : (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
      );
  }, [materials, search, classFilter, boardFilter, subjectFilter, chapterFilter, topicFilter, typeFilter, sortBy]);

  const resetNoteForm = () => {
    setEditingMaterialId(null);
    setUpTitle('');
    setUpClass('Class 12');
    setUpBoard('CBSE');
    setUpSubject('Biology');
    setUpBranchId(isGlobalAdmin ? 'all' : ((currentUser?.branchId as BranchId) || 'sobhan'));
    setUpBatchId('all');
    setUpTeacherName(currentUser?.displayName || '');
    setUpChapter('');
    setUpTopic('');
    setUpType('PDF Notes');
    setUpPublishStatus('published');
    setUpAccessMode('enrolled');
    setUpPagesLabel('16 Pages');
    setUpPreviewText('');
    setUpFileUrl('');
    setUpThumbnailUrl('');
    setUpFileDataUrl(null);
    setUpFileMime(null);
    setUpFileSizeLabel('—');
    setUpProgressPct(null);
    setThumbProgressPct(null);
  };

  const openCreateModal = () => {
    resetNoteForm();
    setShowNoteModal(true);
  };

  const openEditModal = (item: StudyMaterialV2Record) => {
    setEditingMaterialId(item.materialId);
    setUpTitle(item.title);
    setUpClass(item.classLevel || 'Class 12');
    setUpBoard(item.board || 'CBSE');
    setUpSubject(item.subject || 'Biology');
    setUpBranchId((item.branchId as BranchId | 'all') || (isGlobalAdmin ? 'all' : (currentUser?.branchId as BranchId) || 'sobhan'));
    setUpBatchId(item.batchId || 'all');
    setUpTeacherName(item.teacherName || currentUser?.displayName || '');
    setUpChapter(item.chapter || '');
    setUpTopic(item.topic || '');
    setUpType(item.materialType);
    setUpPublishStatus(item.publishStatus);
    setUpAccessMode(item.accessMode);
    setUpPagesLabel(item.pagesLabel || (item.materialType === 'JPG Diagram' ? 'Diagram Plate' : '16 Pages'));
    setUpPreviewText(item.previewText || '');
    setUpFileUrl(item.fileUrl || '');
    setUpThumbnailUrl(item.thumbnailUrl || '');
    setUpFileDataUrl(item.fileDataUrl || null);
    setUpFileMime(item.mimeType || null);
    setUpFileSizeLabel(item.fileSizeLabel || '—');
    setUpProgressPct(null);
    setThumbProgressPct(null);
    setShowNoteModal(true);
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (storageStatus && !storageStatus.configured) {
      showToast(storageStatus.message || 'File storage is not configured on this server.');
      return;
    }
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const maxBytes = isPdf ? MAX_PDF_UPLOAD_BYTES : MAX_THUMBNAIL_UPLOAD_BYTES;
    if (file.size > maxBytes) {
      showToast(
        isPdf
          ? `PDF size exceeds ${Math.round(MAX_PDF_UPLOAD_BYTES / (1024 * 1024))} MB limit.`
          : `Image size exceeds ${Math.round(MAX_THUMBNAIL_UPLOAD_BYTES / (1024 * 1024))} MB limit.`
      );
      return;
    }
    const mime = file.type || (isPdf ? 'application/pdf' : 'image/jpeg');
    setUpProgressPct(1);
    try {
      const uploaded = await uploadMediaWithProgressApi(file, {
        folder: isPdf ? 'materials' : 'thumbnails',
        onProgress: (pct) => setUpProgressPct(pct),
      });
      setUpFileUrl(uploaded.url);
      setUpFileDataUrl(null);
      setUpFileMime(uploaded.contentType || mime);
      setUpFileSizeLabel(formatFileSizeLabel(uploaded.size || file.size));
      if (!upTitle.trim()) {
        setUpTitle(file.name.replace(/\.[^.]+$/, ''));
      }
      showToast('File uploaded to ERI study vault.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUpProgressPct(null);
    }
  };

  const handleThumbnailPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (storageStatus && !storageStatus.configured) {
      showToast(storageStatus.message || 'File storage is not configured on this server.');
      return;
    }
    if (!file.type.startsWith('image/')) {
      showToast('Cover thumbnail must be a PNG, JPG, or WEBP image.');
      return;
    }
    if (file.size > MAX_THUMBNAIL_UPLOAD_BYTES) {
      showToast(`Thumbnail size exceeds ${Math.round(MAX_THUMBNAIL_UPLOAD_BYTES / (1024 * 1024))} MB limit.`);
      return;
    }
    setThumbProgressPct(1);
    try {
      const uploaded = await uploadMediaWithProgressApi(file, {
        folder: 'thumbnails',
        onProgress: (pct) => setThumbProgressPct(pct),
      });
      setUpThumbnailUrl(uploaded.url);
      showToast('Cover thumbnail uploaded.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thumbnail upload failed.');
    } finally {
      setThumbProgressPct(null);
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = upTitle.trim();
    if (!trimmedTitle) {
      showToast('Enter a note title before saving.');
      return;
    }
    const trimmedFileUrl = upFileUrl.trim();
    if (trimmedFileUrl && !isSafeMaterialUrl(trimmedFileUrl)) {
      showToast('Document URL must be a valid https://, http://, or /api/media/... path.');
      return;
    }
    const trimmedThumbUrl = upThumbnailUrl.trim();
    if (trimmedThumbUrl && !isSafeThumbnailUrl(trimmedThumbUrl)) {
      showToast('Thumbnail URL must be a valid https://, http://, or /api/media/... path.');
      return;
    }

    setUpUploading(true);
    try {
      const payload = {
        title: trimmedTitle,
        branchId: isGlobalAdmin ? upBranchId : undefined,
        classLevel: upClass,
        board: upBoard,
        batchId: upBatchId.trim() || 'all',
        subject: upSubject,
        chapter: upChapter.trim(),
        topic: upTopic.trim(),
        teacherName: upTeacherName.trim() || undefined,
        materialType: upType,
        fileUrl: trimmedFileUrl,
        thumbnailUrl: trimmedThumbUrl,
        fileDataUrl: upFileDataUrl,
        mimeType: upFileMime,
        fileSizeLabel: upFileSizeLabel === '—' ? undefined : upFileSizeLabel,
        pagesLabel: upPagesLabel.trim() || (upType === 'JPG Diagram' ? 'Diagram Plate' : '16 Pages'),
        previewText:
          upPreviewText.trim() ||
          `Faculty-uploaded ${upType} for ${upClass} ${upSubject}. Includes exam highlights and board diagrams.`,
        publishStatus: upPublishStatus,
        accessMode: upAccessMode,
      };

      if (editingMaterialId) {
        const res = await updateStudyMaterialApi(editingMaterialId, payload);
        setMaterials((prev) => prev.map((m) => (m.materialId === editingMaterialId ? res.material : m)));
        setShowNoteModal(false);
        resetNoteForm();
        showToast('Study note updated.');
      } else {
        const res = await createStudyMaterialApi(payload);
        setShowNoteModal(false);
        resetNoteForm();
        if (statusTab === 'archived' || (statusTab === 'published' && res.material.publishStatus === 'draft') || (statusTab === 'draft' && res.material.publishStatus === 'published')) {
          await loadMaterials();
        } else {
          setMaterials((prev) => [res.material, ...prev]);
        }
        showToast(
          res.material.publishStatus === 'draft'
            ? 'Study note saved as draft.'
            : 'Study note published to institute library.'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save study note.');
    } finally {
      setUpUploading(false);
    }
  };

  const handleToggleMaterialPublish = async (item: StudyMaterialV2Record) => {
    const nextStatus = item.publishStatus === 'published' ? 'draft' : 'published';
    setTogglingStatusId(item.materialId);
    try {
      const res = await updateStudyMaterialApi(item.materialId, { publishStatus: nextStatus });
      if ((statusTab === 'published' && nextStatus !== 'published') || (statusTab === 'draft' && nextStatus !== 'draft')) {
        setMaterials((prev) => prev.filter((m) => m.materialId !== item.materialId));
      } else {
        setMaterials((prev) => prev.map((m) => (m.materialId === item.materialId ? res.material : m)));
      }
      showToast(nextStatus === 'published' ? 'Study note published.' : 'Study note moved to draft.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update status.');
    } finally {
      setTogglingStatusId(null);
    }
  };

  const handleConfirmArchive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await deleteStudyMaterialApi(archiveTarget.materialId);
      setMaterials((prev) => prev.filter((m) => m.materialId !== archiveTarget.materialId));
      if (previewItem?.materialId === archiveTarget.materialId) setPreviewItem(null);
      setArchiveTarget(null);
      showToast('Study note archived.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to archive study note.');
    } finally {
      setArchiving(false);
    }
  };

  const handleRestore = async (item: StudyMaterialV2Record) => {
    setRestoringId(item.materialId);
    try {
      await restoreStudyMaterialApi(item.materialId);
      setMaterials((prev) => prev.filter((m) => m.materialId !== item.materialId));
      showToast('Study note restored to active library.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to restore study note.');
    } finally {
      setRestoringId(null);
    }
  };

  const handleConfirmPermanentDelete = async () => {
    if (!permanentDeleteTarget) return;
    setDeletingPermanently(true);
    try {
      await deleteStudyMaterialApi(permanentDeleteTarget.materialId, { permanent: true });
      setMaterials((prev) => prev.filter((m) => m.materialId !== permanentDeleteTarget.materialId));
      if (previewItem?.materialId === permanentDeleteTarget.materialId) setPreviewItem(null);
      setPermanentDeleteTarget(null);
      showToast('Study note permanently deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to permanently delete study note.');
    } finally {
      setDeletingPermanently(false);
    }
  };

  const triggerDownload = async (item: StudyMaterialV2Record) => {
    const usesProtectedApi =
      Boolean(item.fileDataUrl) ||
      (item.fileUrl && item.fileUrl.startsWith('/api/media/'));

    if (usesProtectedApi) {
      setDownloadingId(item.materialId);
      try {
        const { blob, filename } = await downloadStudyMaterialBlobApi(item.materialId, false);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename || sanitizeDownloadFilename(item.title, item.mimeType, item.materialType);
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`Downloading "${item.title}"...`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to download study note.');
      } finally {
        setDownloadingId(null);
      }
      return;
    }

    if (item.fileUrl && isSafeMaterialUrl(item.fileUrl)) {
      const a = document.createElement('a');
      a.href = item.fileUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
      showToast(`Opening "${item.title}"...`);
      return;
    }

    const safeSlug = item.title.replace(/[^a-z0-9]+/gi, '_').slice(0, 60) || 'ERI_Note';
    const content = [
      'EDUCATION REVOLUTION INSTITUTE — STUDY MATERIAL',
      `Title: ${item.title}`,
      `Class & Subject: ${item.classLevel} • ${item.subject} (${item.board || 'CBSE'})`,
      `Chapter: ${item.chapter || 'Core Syllabus'}`,
      `Topic: ${item.topic || 'General'}`,
      `Prepared By: ${item.teacherName}`,
      '',
      item.previewText || 'Faculty study notes and key highlights.',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}_ERI_Notes.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Downloaded "${item.title}" summary sheet.`);
  };

  const uploadsDisabled = storageStatus !== null && !storageStatus.configured;
  const previewIsExternalSafe = Boolean(
    previewItem &&
      !previewItem.fileDataUrl &&
      previewItem.fileUrl &&
      !previewItem.fileUrl.startsWith('/api/media/') &&
      isSafeMaterialUrl(previewItem.fileUrl)
  );
  const previewResolvedMime = (previewMime || previewItem?.mimeType || '').toLowerCase();
  const previewIsImage = Boolean(
    previewBlobUrl
      ? previewResolvedMime.startsWith('image/')
      : previewIsExternalSafe && /\.(png|jpe?g|webp)(\?.*)?$/i.test(previewItem?.fileUrl || '')
  );
  const previewIsPdf = Boolean(
    previewBlobUrl
      ? previewResolvedMime.includes('pdf')
      : previewIsExternalSafe && /\.pdf(\?.*)?$/i.test(previewItem?.fileUrl || '')
  );

  return (
    <div className="min-h-screen bg-light-background text-light-on-background">
      <header className="sticky top-0 z-30 bg-light-surface-container-lowest border-b border-light-outline-variant/60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <SafeImage
              src={IMAGES.logo}
              alt="ERI Logo"
              className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg text-light-primary leading-tight truncate">
                Study Material &amp; Notes Library
              </h1>
              <p className="text-[11px] text-light-on-surface-variant truncate">
                PDF Notes, Diagram Plates &amp; Worksheets ({filtered.length} {filtered.length === 1 ? 'Resource' : 'Resources'})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canManageMaterials && (
              <button
                type="button"
                onClick={openCreateModal}
                className="px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">upload_file</span>
                <span className="hidden sm:inline">Upload PDF Note</span>
                <span className="sm:hidden">Upload</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate(isStaff ? 'teacher' : 'student')}
              className="px-3 py-2 rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
            >
              {isStaff ? 'Teacher Portal' : 'Student Portal'}
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
        {/* Honest storage status banner when binary uploads are unavailable */}
        {canManageMaterials && storageStatus && !storageStatus.configured && (
          <div className="rounded-xl border border-warning-container bg-warning-container/40 px-4 py-3 text-xs text-on-warning-container flex items-start gap-2.5">
            <span className="material-symbols-outlined text-base shrink-0 mt-0.5">cloud_off</span>
            <div>
              <p className="font-semibold">Direct file uploads are currently unavailable on this deployment.</p>
              <p className="mt-0.5 opacity-90">
                {storageStatus.message || 'You can still add notes using verified https:// document URLs.'}
              </p>
            </div>
          </div>
        )}

        {/* Staff status tabs */}
        {canManageMaterials && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg bg-light-surface-container-low border border-light-outline-variant/60 p-1 gap-1">
              {(
                [
                  { id: 'active', label: 'Active' },
                  { id: 'published', label: 'Published' },
                  { id: 'draft', label: 'Drafts' },
                  { id: 'archived', label: 'Archived' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusTab(tab.id)}
                  className={`px-3 py-1.5 rounded-md font-label text-xs font-semibold transition cursor-pointer ${
                    statusTab === tab.id
                      ? 'bg-light-primary text-light-on-primary shadow-xs'
                      : 'text-light-on-surface-variant hover:text-light-primary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {storageStatus && storageStatus.configured && (
              <p className="text-[11px] text-light-on-surface-variant">
                Max PDF: {Math.round(storageStatus.maxPdfBytes / (1024 * 1024))} MB • Max Image:{' '}
                {Math.round(storageStatus.maxThumbnailBytes / (1024 * 1024))} MB
              </p>
            )}
          </div>
        )}

        {/* Cascading Hierarchical Filter Bar: Class -> Board -> Subject -> Chapter -> Topic -> Type */}
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes, topics, faculty..."
              aria-label="Search study notes"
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
              aria-label="Filter by class"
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
              value={boardFilter}
              onChange={(e) => {
                setBoardFilter(e.target.value);
                setSubjectFilter('All Subjects');
                setChapterFilter('All Chapters');
                setTopicFilter('All Topics');
              }}
              aria-label="Filter by board"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Boards</option>
              {boardOptions.map((b) => (
                <option key={b} value={b}>
                  {b}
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
              aria-label="Filter by subject"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Subjects</option>
              {subjectOptions.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <select
              value={chapterFilter}
              onChange={(e) => {
                setChapterFilter(e.target.value);
                setTopicFilter('All Topics');
              }}
              aria-label="Filter by chapter"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Chapters</option>
              {chapterOptions.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
            <select
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              aria-label="Filter by topic"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Topics</option>
              {topicOptions.map((tp) => (
                <option key={tp} value={tp}>
                  {tp}
                </option>
              ))}
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by material type"
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Types</option>
              <option>PDF Notes</option>
              <option>JPG Diagram</option>
              <option>Worksheet</option>
            </select>
            <div className="flex gap-2">
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'Newest' | 'Title')}
                aria-label="Sort notes"
                className="flex-1 h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
              >
                <option value="Newest">Sort: Newest First</option>
                <option value="Title">Sort: Alphabetical</option>
              </select>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="px-3 h-10 rounded-lg border border-light-outline-variant text-xs font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Loading, Error, Empty & Grid States */}
        {loading ? (
          <div className="p-10 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center space-y-2">
            <div className="w-6 h-6 border-2 border-light-primary/30 border-t-light-primary rounded-full animate-spin mx-auto" />
            <p className="text-xs text-light-on-surface-variant">Loading verified study materials...</p>
          </div>
        ) : loadError ? (
          <div className="p-8 rounded-xl bg-light-error-container/35 border border-light-error/30 text-center space-y-3">
            <p className="text-xs font-semibold text-light-error">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadMaterials()}
              className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center space-y-3">
            <span className="material-symbols-outlined text-3xl text-light-outline">menu_book</span>
            <p className="text-sm font-semibold text-light-primary">
              {statusTab === 'archived'
                ? 'No archived study notes found.'
                : hasActiveFilters
                ? 'No study materials match the selected filters.'
                : 'No study materials are available here yet.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((item) => {
              const canManageItem = canManageMaterialItem(item);
              const safeThumb = item.thumbnailUrl && isSafeThumbnailUrl(item.thumbnailUrl) ? item.thumbnailUrl : '';
              return (
                <article
                  key={item.materialId}
                  className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 overflow-hidden flex flex-col justify-between shadow-xs"
                >
                  <div>
                    {safeThumb && (
                      <div className="relative h-36 w-full bg-light-surface-container-low border-b border-light-outline-variant/40 overflow-hidden">
                        <SafeImage
                          src={safeThumb}
                          alt={item.title}
                          className="w-full h-full object-cover"
                          fallbackText={item.subject}
                        />
                      </div>
                    )}
                    <div className="p-5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-2.5 py-0.5 rounded-md font-label text-[11px] font-semibold ${
                              item.materialType === 'PDF Notes'
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : item.materialType === 'JPG Diagram'
                                ? 'bg-light-tertiary-container text-light-on-tertiary-container'
                                : 'bg-success-container text-on-success-container'
                            }`}
                          >
                            {item.materialType}
                          </span>
                          {item.archived && (
                            <span className="px-2 py-0.5 rounded-md bg-light-error-container text-light-error font-label text-[10px] font-bold">
                              Archived
                            </span>
                          )}
                          {!item.archived && item.publishStatus === 'draft' && (
                            <span className="px-2 py-0.5 rounded-md bg-warning-container text-on-warning-container font-label text-[10px] font-bold">
                              Draft
                            </span>
                          )}
                          {item.accessMode === 'free' && (
                            <span className="px-2 py-0.5 rounded-md bg-success-container text-on-success-container font-label text-[10px] font-bold">
                              Free
                            </span>
                          )}
                          {item.accessMode === 'paid' && (
                            <span className="px-2 py-0.5 rounded-md bg-light-tertiary-container text-light-on-tertiary-container font-label text-[10px] font-bold">
                              Paid Only
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-light-outline">
                          {item.fileSizeLabel} • {item.pagesLabel}
                        </span>
                      </div>

                      <h2 className="font-title text-base font-bold text-light-primary leading-snug">{item.title}</h2>
                      <p className="text-xs text-light-on-surface-variant line-clamp-2">{item.previewText}</p>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-light-on-surface-variant pt-1">
                        <span>
                          {item.classLevel} • {item.board || 'CBSE'} • {item.subject}
                          {item.chapter ? ` • ${item.chapter}` : ''}
                          {item.topic ? ` • ${item.topic}` : ''}
                        </span>
                        <span className="font-medium">{item.teacherName}</span>
                      </div>
                      {isStaff && (
                        <p className="text-[10px] text-light-outline font-mono">
                          Branch: {BRANCH_LABELS[item.branchId] || item.branchId}
                          {item.batchId && item.batchId !== 'all' ? ` • Batch: ${item.batchId}` : ''}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="px-5 pb-4 pt-3 border-t border-light-outline-variant/40 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      className="flex-1 min-w-[76px] py-2 rounded-lg border border-light-outline-variant font-label text-xs font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      disabled={downloadingId === item.materialId}
                      onClick={() => void triggerDownload(item)}
                      className="flex-1 min-w-[84px] py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
                    >
                      {downloadingId === item.materialId ? 'Fetching...' : 'Download'}
                    </button>

                    {canManageItem && !item.archived && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          title="Edit metadata"
                          aria-label="Edit note"
                          className="px-2.5 py-2 rounded-lg border border-light-outline-variant text-light-primary hover:bg-light-surface-container cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-base">edit</span>
                        </button>
                        <button
                          type="button"
                          disabled={togglingStatusId === item.materialId}
                          onClick={() => void handleToggleMaterialPublish(item)}
                          title={item.publishStatus === 'published' ? 'Move to Draft' : 'Publish Note'}
                          className="px-2.5 py-2 rounded-lg border border-light-outline-variant text-light-primary hover:bg-light-surface-container font-label text-[11px] font-semibold disabled:opacity-60 cursor-pointer"
                        >
                          {item.publishStatus === 'published' ? 'Draft' : 'Publish'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setArchiveTarget(item)}
                          title="Archive note"
                          aria-label="Archive note"
                          className="px-2.5 py-2 rounded-lg border border-light-error/30 text-light-error hover:bg-light-error-container cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-base">archive</span>
                        </button>
                      </>
                    )}

                    {canManageItem && item.archived && (
                      <>
                        <button
                          type="button"
                          disabled={restoringId === item.materialId}
                          onClick={() => void handleRestore(item)}
                          className="px-3 py-2 rounded-lg border border-light-primary/40 text-light-primary hover:bg-light-surface-container font-label text-[11px] font-semibold disabled:opacity-60 cursor-pointer"
                        >
                          {restoringId === item.materialId ? 'Restoring...' : 'Restore'}
                        </button>
                        {isGlobalAdmin && (
                          <button
                            type="button"
                            onClick={() => setPermanentDeleteTarget(item)}
                            title="Permanently delete note"
                            aria-label="Permanently delete note"
                            className="px-2.5 py-2 rounded-lg border border-light-error/40 text-light-error hover:bg-light-error-container cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-base">delete_forever</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="font-label text-xs font-semibold text-light-secondary">
                  {previewItem.classLevel} • {previewItem.board || 'CBSE'} • {previewItem.subject} • {previewItem.materialType}
                </span>
                <h3 className="font-display text-lg text-light-primary mt-0.5">{previewItem.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Close preview"
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            {previewLoading ? (
              <div className="h-72 rounded-xl border border-light-outline-variant/50 bg-light-surface-container-low flex flex-col items-center justify-center gap-2 text-xs text-light-on-surface-variant">
                <div className="w-6 h-6 border-2 border-light-primary/30 border-t-light-primary rounded-full animate-spin" />
                <span>Loading protected preview...</span>
              </div>
            ) : previewError ? (
              <div className="p-5 rounded-xl border border-light-error/30 bg-light-error-container/30 text-xs text-light-error">
                {previewError}
              </div>
            ) : previewIsImage ? (
              <div className="rounded-xl overflow-hidden border border-light-outline-variant/50 bg-light-surface-container-low">
                <SafeImage
                  src={previewBlobUrl || previewItem.fileUrl}
                  alt={previewItem.title}
                  className="w-full max-h-[26rem] object-contain"
                  fallbackText="Diagram Preview"
                />
              </div>
            ) : previewIsPdf ? (
              <iframe
                src={previewBlobUrl || previewItem.fileUrl}
                title={previewItem.title}
                className="w-full h-[28rem] rounded-xl border border-light-outline-variant/50 bg-white"
              />
            ) : previewItem.thumbnailUrl && isSafeThumbnailUrl(previewItem.thumbnailUrl) ? (
              <div className="rounded-xl overflow-hidden border border-light-outline-variant/50 bg-light-surface-container-low">
                <SafeImage
                  src={previewItem.thumbnailUrl}
                  alt={previewItem.title}
                  className="w-full max-h-64 object-contain"
                  fallbackText={previewItem.subject}
                />
              </div>
            ) : null}

            <div className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant/50 text-xs space-y-2">
              <p className="font-mono text-light-outline">
                Prepared by {previewItem.teacherName} • {previewItem.createdAt.slice(0, 10)} • Board: {previewItem.board || 'CBSE'} • {previewItem.pagesLabel}
              </p>
              <p className="text-sm text-light-on-surface leading-relaxed">{previewItem.previewText}</p>
              {previewIsExternalSafe && !previewIsImage && !previewIsPdf && (
                <a
                  href={previewItem.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-light-primary font-semibold underline pt-1"
                >
                  Open External Document
                  <span className="material-symbols-outlined text-sm">open_in_new</span>
                </a>
              )}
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
                disabled={downloadingId === previewItem.materialId}
                onClick={() => void triggerDownload(previewItem)}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {downloadingId === previewItem.materialId ? 'Fetching...' : 'Download Resource'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified Upload / Edit Note Modal */}
      {showNoteModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg text-light-primary">
                {editingMaterialId ? 'Edit Study Note' : 'Upload Study Note'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowNoteModal(false);
                  resetNoteForm();
                }}
                aria-label="Close modal"
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <form onSubmit={handleSaveNote} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Material Title *</label>
                <input
                  type="text"
                  required
                  value={upTitle}
                  onChange={(e) => setUpTitle(e.target.value)}
                  placeholder="e.g., Ch. 6: Electrochemistry Quick Formula PDF"
                  className="w-full h-10 px-3 rounded-lg border border-light-outline-variant"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Class</label>
                  <select
                    value={upClass}
                    onChange={(e) => setUpClass(e.target.value)}
                    className="w-full h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    {BASE_CLASSES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Board</label>
                  <select
                    value={upBoard}
                    onChange={(e) => setUpBoard(e.target.value)}
                    className="w-full h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    {BASE_BOARDS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Subject</label>
                  <select
                    value={upSubject}
                    onChange={(e) => setUpSubject(e.target.value)}
                    className="w-full h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    {BASE_SUBJECTS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Type</label>
                  <select
                    value={upType}
                    onChange={(e) => setUpType(e.target.value as 'PDF Notes' | 'JPG Diagram' | 'Worksheet')}
                    className="w-full h-10 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option>PDF Notes</option>
                    <option>JPG Diagram</option>
                    <option>Worksheet</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                  <label className="block font-semibold mb-1">Topic</label>
                  <input
                    type="text"
                    value={upTopic}
                    onChange={(e) => setUpTopic(e.target.value)}
                    placeholder="e.g., DNA Replication"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Branch</label>
                  {isGlobalAdmin ? (
                    <select
                      value={upBranchId}
                      onChange={(e) => setUpBranchId(e.target.value as BranchId | 'all')}
                      className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                    >
                      <option value="all">All Branches</option>
                      <option value="sobhan">Sobhan</option>
                      <option value="allalpatti">Allalpatti</option>
                      <option value="online-global">Online Global</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      readOnly
                      value={BRANCH_LABELS[currentUser?.branchId || 'sobhan'] || currentUser?.branchId || 'Sobhan'}
                      className="w-full h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low text-light-on-surface-variant"
                    />
                  )}
                </div>
                <div>
                  <label className="block font-semibold mb-1">Batch ID</label>
                  <input
                    type="text"
                    value={upBatchId}
                    onChange={(e) => setUpBatchId(e.target.value)}
                    placeholder="all"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Faculty Name</label>
                  <input
                    type="text"
                    value={upTeacherName}
                    onChange={(e) => setUpTeacherName(e.target.value)}
                    placeholder="Instructor name"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Publish Status</label>
                  <select
                    value={upPublishStatus}
                    onChange={(e) => setUpPublishStatus(e.target.value as 'published' | 'draft')}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="published">Published (Visible)</option>
                    <option value="draft">Draft (Staff Only)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Visibility Access</label>
                  <select
                    value={upAccessMode}
                    onChange={(e) => setUpAccessMode(e.target.value as 'enrolled' | 'free' | 'paid')}
                    className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="enrolled">Enrolled Students</option>
                    <option value="free">Free (All Signed-In)</option>
                    <option value="paid">Paid Fee Only</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Pages / Format</label>
                  <input
                    type="text"
                    value={upPagesLabel}
                    onChange={(e) => setUpPagesLabel(e.target.value)}
                    placeholder="e.g., 16 Pages"
                    className="w-full h-9 px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 space-y-2">
                <label className="block font-semibold">
                  Attach Note File (PDF ≤ 25 MB, JPG/PNG/WEBP ≤ 5 MB)
                </label>
                {uploadsDisabled ? (
                  <p className="text-[11px] text-on-warning-container">
                    Direct uploads are disabled because file storage is not configured. Provide a verified https:// URL below.
                  </p>
                ) : (
                  <input
                    type="file"
                    accept="application/pdf,image/png,image/jpeg,image/webp"
                    onChange={handleFilePick}
                    disabled={upProgressPct !== null}
                    className="w-full text-[11px]"
                  />
                )}
                {upProgressPct !== null && (
                  <div className="space-y-1">
                    <div className="flex justify-between font-mono text-[10px]">
                      <span>Uploading study file...</span>
                      <span>{upProgressPct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                      <div className="h-full bg-light-primary transition-all" style={{ width: `${upProgressPct}%` }} />
                    </div>
                  </div>
                )}
                <input
                  type="text"
                  value={upFileUrl}
                  onChange={(e) => setUpFileUrl(e.target.value)}
                  placeholder="Or paste /api/media/materials/... or https://..."
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                />
              </div>

              <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant/50 space-y-2">
                <label className="block font-semibold">Optional Cover Thumbnail (PNG/JPG/WEBP ≤ 5 MB)</label>
                {!uploadsDisabled && (
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleThumbnailPick}
                    disabled={thumbProgressPct !== null}
                    className="w-full text-[11px]"
                  />
                )}
                {thumbProgressPct !== null && (
                  <div className="space-y-1">
                    <div className="flex justify-between font-mono text-[10px]">
                      <span>Uploading thumbnail...</span>
                      <span>{thumbProgressPct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                      <div className="h-full bg-light-primary transition-all" style={{ width: `${thumbProgressPct}%` }} />
                    </div>
                  </div>
                )}
                <input
                  type="text"
                  value={upThumbnailUrl}
                  onChange={(e) => setUpThumbnailUrl(e.target.value)}
                  placeholder="/api/media/thumbnails/... or https://..."
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">Description / Key Highlights</label>
                <textarea
                  rows={2}
                  value={upPreviewText}
                  onChange={(e) => setUpPreviewText(e.target.value)}
                  placeholder="Write summary notes or formula highlights..."
                  className="w-full p-2.5 rounded-lg border border-light-outline-variant"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowNoteModal(false);
                    resetNoteForm();
                  }}
                  className="px-4 py-2 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={upUploading || upProgressPct !== null || thumbProgressPct !== null}
                  className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {upUploading
                    ? 'Saving...'
                    : editingMaterialId
                    ? 'Save Changes'
                    : upPublishStatus === 'draft'
                    ? 'Save Draft'
                    : 'Publish Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive Confirmation Modal */}
      {archiveTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg text-light-primary">Archive Study Note?</h3>
            <p className="text-xs text-light-on-surface-variant leading-relaxed">
              &ldquo;{archiveTarget.title}&rdquo; will be hidden from students and removed from active downloads. You can restore it later from the Archived tab.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={archiving}
                onClick={() => setArchiveTarget(null)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={archiving}
                onClick={() => void handleConfirmArchive()}
                className="px-4 py-2 rounded-lg bg-light-error text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {archiving ? 'Archiving...' : 'Archive Note'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Confirmation Modal (Global Admin Only) */}
      {permanentDeleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg text-light-error">Permanently Delete Study Note?</h3>
            <p className="text-xs text-light-on-surface-variant leading-relaxed">
              This will permanently remove &ldquo;{permanentDeleteTarget.title}&rdquo; and delete its stored file if no other notes reference it. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingPermanently}
                onClick={() => setPermanentDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingPermanently}
                onClick={() => void handleConfirmPermanentDelete()}
                className="px-4 py-2 rounded-lg bg-light-error text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {deletingPermanently ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
