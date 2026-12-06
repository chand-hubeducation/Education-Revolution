import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  createAnnouncementV2Api,
  createCmsItemApi,
  deleteAdminCourseApi,
  deleteAdminPosterApi,
  deleteAdminSiteAnnouncementApi,
  deleteAdminTeacherApi,
  deleteAdminVideoApi,
  deleteAnnouncementV2Api,
  deleteCmsItemApi,
  fetchAnnouncementsV2Api,
  fetchCmsItemsApi,
  fetchSiteVisibilityApi,
  saveAdminCourseApi,
  saveAdminPosterApi,
  saveAdminTeacherApi,
  saveAdminVideoApi,
  updateAdminBranchesApi,
  updateAdminContactApi,
  updateAnnouncementV2Api,
  updateCmsItemApi,
  updateSiteVisibilityApi,
} from '../services/apiService';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from './SafeImage';
import {
  AnnouncementV2Record,
  CmsSectionType,
  SiteBranchItem,
  SiteCmsItemRecord,
  SiteContactConfig,
  SiteSectionVisibilityRecord,
} from '../types';

type ManagerTab =
  | 'branches'
  | 'contact'
  | 'sections'
  | 'cms_blocks'
  | 'posters'
  | 'courses'
  | 'teachers'
  | 'videos'
  | 'announcements';

export const AdminSiteManager: React.FC = () => {
  const { publicSiteData, refreshPublicSiteData, showToast } = useApp();
  const [tab, setTab] = useState<ManagerTab>('branches');
  const [busy, setBusy] = useState(false);

  // Branch config state
  const [branchesDraft, setBranchesDraft] = useState<SiteBranchItem[]>([]);
  // Contact config state
  const [contactDraft, setContactDraft] = useState<SiteContactConfig>({
    phonePrimary: '+91 7319785754',
    whatsappNumber: '917319785754',
    email: 'educationrevolution90@gmail.com',
    instagramUrl: '',
    youtubeUrl: '',
    facebookUrl: '',
    telegramUrl: '',
  });

  // New Poster state
  const [posterTitle, setPosterTitle] = useState('');
  const [posterSubtitle, setPosterSubtitle] = useState('');
  const [posterBadge, setPosterBadge] = useState('Featured Batch');
  const [posterCtaLabel, setPosterCtaLabel] = useState('Enquire Now');
  const [posterCtaAction, setPosterCtaAction] = useState('scroll_enquiry');
  const [posterImageUrl, setPosterImageUrl] = useState<string>(IMAGES.respirationPoster);
  const [posterBase64, setPosterBase64] = useState<string | undefined>(undefined);

  // New Course state
  const [courseTag, setCourseTag] = useState('Classes 4–10');
  const [courseTitle, setCourseTitle] = useState('');
  const [courseBoards, setCourseBoards] = useState('CBSE | ICSE');
  const [courseHighlights, setCourseHighlights] = useState('Concept Clarity, Weekly Assessments');
  const [courseOverview, setCourseOverview] = useState('');

  // New Teacher state
  const [teacherName, setTeacherName] = useState('');
  const [teacherRole, setTeacherRole] = useState('Faculty Mentor');
  const [teacherSubjects, setTeacherSubjects] = useState('');
  const [teacherBio, setTeacherBio] = useState('');
  const [teacherPhotoUrl, setTeacherPhotoUrl] = useState<string>(IMAGES.chandSir);

  // New Video state
  const [videoTitle, setVideoTitle] = useState('');
  const [videoSubject, setVideoSubject] = useState('Biology');
  const [videoClass, setVideoClass] = useState('Class 10');
  const [videoTeacher, setVideoTeacher] = useState('Chand Sir');
  const [videoDuration, setVideoDuration] = useState('20:00');
  const [videoThumb, setVideoThumb] = useState<string>(IMAGES.smartBoardHeart);
  const [videoDesc, setVideoDesc] = useState('');

  // Scheduled Announcements V2 state
  const [annTitle, setAnnTitle] = useState('');
  const [annCategory, setAnnCategory] = useState('Institute Notice');
  const [annAudience, setAnnAudience] = useState<'all' | 'student' | 'teacher' | 'public'>('all');
  const [annBranch, setAnnBranch] = useState('all');
  const [annEventDate, setAnnEventDate] = useState('');
  const [annPublishAt, setAnnPublishAt] = useState('');
  const [annExpiresAt, setAnnExpiresAt] = useState('');
  const [annPublishStatus, setAnnPublishStatus] = useState<'published' | 'draft'>('published');
  const [annPinned, setAnnPinned] = useState(false);
  const [annNotifyEmail, setAnnNotifyEmail] = useState(false);
  const [annBody, setAnnBody] = useState('');
  const [scheduledNotices, setScheduledNotices] = useState<AnnouncementV2Record[]>([]);

  // Section visibility & CMS blocks state
  const [sectionsDraft, setSectionsDraft] = useState<SiteSectionVisibilityRecord[]>([]);
  const [cmsItems, setCmsItems] = useState<SiteCmsItemRecord[]>([]);
  const [cmsType, setCmsType] = useState<CmsSectionType>('event');
  const [cmsTitle, setCmsTitle] = useState('');
  const [cmsSubtitle, setCmsSubtitle] = useState('');
  const [cmsBody, setCmsBody] = useState('');
  const [cmsImageUrl, setCmsImageUrl] = useState('');
  const [cmsLinkUrl, setCmsLinkUrl] = useState('');
  const [cmsEventDate, setCmsEventDate] = useState('');

  const loadPhase7CmsData = async () => {
    try {
      const [annRes, cmsRes, visRes] = await Promise.all([
        fetchAnnouncementsV2Api({ includeScheduled: true }),
        fetchCmsItemsApi({ includeDrafts: true }),
        fetchSiteVisibilityApi(),
      ]);
      setScheduledNotices(annRes.announcements || []);
      setCmsItems(cmsRes.items || []);
      setSectionsDraft(visRes.sections || []);
    } catch {
      // Fallback safely to publicSiteData
    }
  };

  useEffect(() => {
    if (publicSiteData?.branches) {
      setBranchesDraft(publicSiteData.branches);
    }
    if (publicSiteData?.contact) {
      setContactDraft(publicSiteData.contact);
    }
    if (publicSiteData?.sectionVisibility && sectionsDraft.length === 0) {
      setSectionsDraft(publicSiteData.sectionVisibility);
    }
  }, [publicSiteData]);

  useEffect(() => {
    void loadPhase7CmsData();
  }, []);

  const handleFileUpload = (file: File | undefined, onLoaded: (dataUrl: string) => void) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      showToast('Please select a PNG, JPG, or WEBP image file.');
      return;
    }
    if (file.size > 3.5 * 1024 * 1024) {
      showToast('Image must be smaller than 3.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onLoaded(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBranches = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateAdminBranchesApi(branchesDraft);
      await refreshPublicSiteData();
      showToast('Branch addresses & Google Maps links saved live.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save branches.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateAdminContactApi(contactDraft);
      await refreshPublicSiteData();
      showToast('Contact details & social channels updated live.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save contact details.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPoster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!posterTitle.trim()) return;
    setBusy(true);
    try {
      await saveAdminPosterApi({
        title: posterTitle.trim(),
        subtitle: posterSubtitle.trim(),
        badge: posterBadge.trim(),
        ctaLabel: posterCtaLabel.trim(),
        ctaAction: posterCtaAction,
        imageUrl: posterImageUrl.trim(),
        imageBase64: posterBase64,
      });
      await refreshPublicSiteData();
      setPosterTitle('');
      setPosterSubtitle('');
      setPosterBase64(undefined);
      showToast('Poster added to public homepage gallery.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add poster.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseTitle.trim()) return;
    setBusy(true);
    try {
      await saveAdminCourseApi({
        tag: courseTag.trim(),
        title: courseTitle.trim(),
        boards: courseBoards.trim(),
        highlights: courseHighlights
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        overview: courseOverview.trim(),
      });
      await refreshPublicSiteData();
      setCourseTitle('');
      setCourseOverview('');
      showToast('Course published to public website.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to publish course.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teacherName.trim()) return;
    setBusy(true);
    try {
      await saveAdminTeacherApi({
        name: teacherName.trim(),
        role: teacherRole.trim(),
        subjects: teacherSubjects.trim(),
        bio: teacherBio.trim(),
        photoUrl: teacherPhotoUrl.trim(),
      });
      await refreshPublicSiteData();
      setTeacherName('');
      setTeacherSubjects('');
      setTeacherBio('');
      showToast('Teacher profile saved.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save teacher.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoTitle.trim()) return;
    setBusy(true);
    try {
      await saveAdminVideoApi({
        title: videoTitle.trim(),
        subject: videoSubject.trim(),
        classLevel: videoClass.trim(),
        teacherName: videoTeacher.trim(),
        duration: videoDuration.trim(),
        thumbnailUrl: videoThumb.trim(),
        description: videoDesc.trim(),
        isFeaturedPreview: true,
      });
      await refreshPublicSiteData();
      setVideoTitle('');
      setVideoDesc('');
      showToast('Classroom video added to public showcase.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add video.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) return;
    setBusy(true);
    try {
      const res = await createAnnouncementV2Api({
        title: annTitle.trim(),
        category: annCategory.trim() || 'Institute Notice',
        body: annBody.trim(),
        branchId: annBranch,
        audience: annAudience,
        pinned: annPinned,
        publishStatus: annPublishStatus,
        publishAt: annPublishAt ? new Date(annPublishAt).toISOString() : null,
        eventDate: annEventDate.trim() || null,
        expiresAt: annExpiresAt ? new Date(annExpiresAt).toISOString() : null,
        notifyEmail: annNotifyEmail,
      });
      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
      setAnnTitle('');
      setAnnBody('');
      setAnnEventDate('');
      setAnnPublishAt('');
      setAnnExpiresAt('');
      setAnnPinned(false);
      showToast(
        res.notifiedCount > 0
          ? `Announcement saved (${res.notifiedCount} in-app notifications sent).`
          : 'Scheduled / draft announcement saved.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to publish announcement.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSections = async () => {
    if (sectionsDraft.length === 0) return;
    setBusy(true);
    try {
      const res = await updateSiteVisibilityApi(
        sectionsDraft.map((s) => ({
          sectionKey: s.sectionKey,
          visible: s.visible,
          sortOrder: s.sortOrder,
          label: s.label,
        }))
      );
      setSectionsDraft(res.sections);
      await refreshPublicSiteData();
      showToast('Homepage section visibility saved.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save section visibility.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCmsItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmsTitle.trim()) return;
    setBusy(true);
    try {
      await createCmsItemApi({
        sectionType: cmsType,
        title: cmsTitle.trim(),
        subtitle: cmsSubtitle.trim(),
        body: cmsBody.trim(),
        imageUrl: cmsImageUrl.trim(),
        linkUrl: cmsLinkUrl.trim(),
        published: true,
        meta: cmsEventDate ? { eventDate: cmsEventDate.trim() } : {},
      });
      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
      setCmsTitle('');
      setCmsSubtitle('');
      setCmsBody('');
      setCmsImageUrl('');
      setCmsLinkUrl('');
      setCmsEventDate('');
      showToast('Homepage CMS item published.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save CMS item.');
    } finally {
      setBusy(false);
    }
  };

  const TABS: Array<{ id: ManagerTab; label: string; icon: string }> = [
    { id: 'branches', label: 'Branches & Maps', icon: 'location_on' },
    { id: 'contact', label: 'Contact & Social', icon: 'contact_phone' },
    { id: 'sections', label: 'Page Sections', icon: 'view_agenda' },
    { id: 'cms_blocks', label: 'Events, Gallery & FAQs', icon: 'dashboard_customize' },
    { id: 'posters', label: 'Posters & Slides', icon: 'collections' },
    { id: 'courses', label: 'Courses', icon: 'menu_book' },
    { id: 'teachers', label: 'Teachers', icon: 'school' },
    { id: 'videos', label: 'Classroom Videos', icon: 'play_circle' },
    { id: 'announcements', label: 'Scheduled Notices', icon: 'campaign' },
  ];

  return (
    <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-title text-base font-bold text-light-primary">
            Public Website &amp; Branch Configuration CMS
          </h2>
          <p className="text-xs text-light-on-surface-variant">
            Manage verified Darbhanga branch addresses, Google Maps links, social URLs, posters, courses, faculty, and
            public notices live.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshPublicSiteData()}
          className="px-3 min-h-[36px] rounded-lg border border-light-outline-variant text-xs font-label font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
        >
          Sync Site State
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-light-outline-variant/50 pb-3">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 min-h-[36px] rounded-lg font-label text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              tab === t.id
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-low text-light-primary hover:bg-light-surface-container'
            }`}
          >
            <span className="material-symbols-outlined text-base">{t.icon}</span>
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {/* 1. BRANCHES */}
      {tab === 'branches' && (
        <form onSubmit={handleSaveBranches} className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {branchesDraft.map((branch, idx) => (
              <div
                key={branch.id}
                className="rounded-xl border border-light-outline-variant/70 bg-light-surface p-4 space-y-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-title text-sm font-bold text-light-primary">{branch.name}</span>
                  <span className="font-mono text-[10px] text-light-on-surface-variant">ID: {branch.id}</span>
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Branch Name</label>
                  <input
                    type="text"
                    value={branch.name}
                    onChange={(e) =>
                      setBranchesDraft((prev) =>
                        prev.map((b, i) => (i === idx ? { ...b, name: e.target.value } : b))
                      )
                    }
                    className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Verified Street Address</label>
                  <input
                    type="text"
                    value={branch.address}
                    onChange={(e) =>
                      setBranchesDraft((prev) =>
                        prev.map((b, i) => (i === idx ? { ...b, address: e.target.value } : b))
                      )
                    }
                    className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-light-primary mb-1">Contact Phone</label>
                    <input
                      type="text"
                      value={branch.phone}
                      onChange={(e) =>
                        setBranchesDraft((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, phone: e.target.value } : b))
                        )
                      }
                      className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-light-primary mb-1">Google Rating Label</label>
                    <input
                      type="text"
                      value={branch.ratingLabel}
                      onChange={(e) =>
                        setBranchesDraft((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, ratingLabel: e.target.value } : b))
                        )
                      }
                      placeholder="Optional"
                      className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Hours / Timings</label>
                  <input
                    type="text"
                    value={branch.timings}
                    onChange={(e) =>
                      setBranchesDraft((prev) =>
                        prev.map((b, i) => (i === idx ? { ...b, timings: e.target.value } : b))
                      )
                    }
                    className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Verified Google Maps URL</label>
                  <input
                    type="url"
                    value={branch.mapsUrl}
                    onChange={(e) =>
                      setBranchesDraft((prev) =>
                        prev.map((b, i) => (i === idx ? { ...b, mapsUrl: e.target.value } : b))
                      )
                    }
                    className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
                  />
                </div>
              </div>
            ))}
          </div>
          <button
            type="submit"
            disabled={busy}
            className="px-5 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary disabled:opacity-60 cursor-pointer"
          >
            {busy ? 'Saving Branches...' : 'Save Branch Addresses & Maps'}
          </button>
        </form>
      )}

      {/* 2. CONTACT & SOCIAL */}
      {tab === 'contact' && (
        <form onSubmit={handleSaveContact} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-light-primary mb-1">Primary Phone</label>
            <input
              type="text"
              value={contactDraft.phonePrimary}
              onChange={(e) => setContactDraft((c) => ({ ...c, phonePrimary: e.target.value }))}
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
            />
          </div>
          <div>
            <label className="block font-semibold text-light-primary mb-1">WhatsApp Number (digits with 91)</label>
            <input
              type="text"
              value={contactDraft.whatsappNumber}
              onChange={(e) => setContactDraft((c) => ({ ...c, whatsappNumber: e.target.value }))}
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono"
            />
          </div>
          <div>
            <label className="block font-semibold text-light-primary mb-1">Official Email</label>
            <input
              type="email"
              value={contactDraft.email}
              onChange={(e) => setContactDraft((c) => ({ ...c, email: e.target.value }))}
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
            />
          </div>
          <div>
            <label className="block font-semibold text-light-primary mb-1">YouTube Channel URL (optional)</label>
            <input
              type="url"
              value={contactDraft.youtubeUrl}
              onChange={(e) => setContactDraft((c) => ({ ...c, youtubeUrl: e.target.value }))}
              placeholder="https://youtube.com/@..."
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
            />
          </div>
          <div>
            <label className="block font-semibold text-light-primary mb-1">Instagram URL (optional)</label>
            <input
              type="url"
              value={contactDraft.instagramUrl}
              onChange={(e) => setContactDraft((c) => ({ ...c, instagramUrl: e.target.value }))}
              placeholder="https://instagram.com/..."
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
            />
          </div>
          <div>
            <label className="block font-semibold text-light-primary mb-1">Telegram / Facebook URL (optional)</label>
            <input
              type="url"
              value={contactDraft.telegramUrl}
              onChange={(e) => setContactDraft((c) => ({ ...c, telegramUrl: e.target.value }))}
              placeholder="https://t.me/..."
              className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <button
              type="submit"
              disabled={busy}
              className="px-5 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Save Official Contact & Channels'}
            </button>
          </div>
        </form>
      )}

      {/* 2B. PAGE SECTIONS VISIBILITY */}
      {tab === 'sections' && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-light-on-surface-variant">
              Toggle which public homepage blocks are visible to visitors without touching source code.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveSections()}
              className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Save Section Visibility'}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {sectionsDraft.map((sec) => (
              <label
                key={sec.sectionKey}
                className="flex items-center justify-between gap-3 rounded-xl border border-light-outline-variant/70 bg-light-surface p-3.5 cursor-pointer"
              >
                <div>
                  <p className="font-bold text-light-primary">{sec.label}</p>
                  <p className="font-mono text-[10px] text-light-on-surface-variant">{sec.sectionKey}</p>
                </div>
                <input
                  type="checkbox"
                  checked={sec.visible}
                  onChange={(e) =>
                    setSectionsDraft((prev) =>
                      prev.map((item) =>
                        item.sectionKey === sec.sectionKey ? { ...item, visible: e.target.checked } : item
                      )
                    )
                  }
                  className="w-4 h-4 accent-light-primary cursor-pointer"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {/* 2C. CMS BLOCKS (EVENTS, GALLERY, FAQS, IMPORTANT LINKS, TESTIMONIALS) */}
      {tab === 'cms_blocks' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form
            onSubmit={handleCreateCmsItem}
            className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface"
          >
            <h3 className="font-title text-sm font-bold text-light-primary">
              Add Homepage Event / Gallery / FAQ / Link
            </h3>
            <select
              value={cmsType}
              onChange={(e) => setCmsType(e.target.value as CmsSectionType)}
              className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            >
              <option value="event">Upcoming Event / Workshop</option>
              <option value="gallery">Campus Photo Gallery Item</option>
              <option value="faq">Frequently Asked Question (FAQ)</option>
              <option value="important_link">Important Link / Admission Portal</option>
              <option value="testimonial">Verified Student Testimonial</option>
            </select>
            <input
              type="text"
              value={cmsTitle}
              onChange={(e) => setCmsTitle(e.target.value)}
              placeholder="Title / Question *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={cmsSubtitle}
                onChange={(e) => setCmsSubtitle(e.target.value)}
                placeholder="Subtitle / Branch / Category"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="date"
                value={cmsEventDate}
                onChange={(e) => setCmsEventDate(e.target.value)}
                title="Optional Event Date"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
            </div>
            <textarea
              rows={2}
              value={cmsBody}
              onChange={(e) => setCmsBody(e.target.value)}
              placeholder="Answer, event details, or verified caption"
              className="w-full p-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={cmsImageUrl}
                onChange={(e) => setCmsImageUrl(e.target.value)}
                placeholder="Image path (/assets/...)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
              />
              <input
                type="text"
                value={cmsLinkUrl}
                onChange={(e) => setCmsLinkUrl(e.target.value)}
                placeholder="Optional link (/... or https://)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Publishing...' : 'Add Homepage Content Block'}
            </button>
          </form>

          <div className="lg:col-span-7 space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
            {cmsItems.map((item) => (
              <div
                key={item.itemId}
                className="rounded-xl border border-light-outline-variant/70 p-3 bg-light-surface flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-light-primary-container text-light-on-primary-container font-mono text-[10px] font-bold uppercase">
                      {item.sectionType}
                    </span>
                    <span className="font-mono text-[10px] text-light-on-surface-variant">
                      {item.published ? 'Published' : 'Hidden'}
                    </span>
                  </div>
                  <p className="font-bold text-light-primary truncate">{item.title}</p>
                  {item.body && <p className="text-[11px] text-light-on-surface-variant line-clamp-2">{item.body}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      await updateCmsItemApi(item.itemId, { published: !item.published });
                      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
                      showToast(item.published ? 'Item hidden from homepage.' : 'Item published live.');
                    }}
                    className="px-2.5 py-1 rounded border border-light-outline-variant font-semibold text-[11px] cursor-pointer"
                  >
                    {item.published ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteCmsItemApi(item.itemId);
                      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
                      showToast('CMS item removed.');
                    }}
                    className="text-[11px] font-semibold text-light-error hover:underline cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. POSTERS */}
      {tab === 'posters' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form onSubmit={handleAddPoster} className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface">
            <h3 className="font-title text-sm font-bold text-light-primary">Upload / Add Promotional Poster</h3>
            <input
              type="text"
              value={posterTitle}
              onChange={(e) => setPosterTitle(e.target.value)}
              placeholder="Poster Headline *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <input
              type="text"
              value={posterSubtitle}
              onChange={(e) => setPosterSubtitle(e.target.value)}
              placeholder="Short description / batch details"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={posterBadge}
                onChange={(e) => setPosterBadge(e.target.value)}
                placeholder="Badge (e.g., CBSE 2027)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={posterCtaLabel}
                onChange={(e) => setPosterCtaLabel(e.target.value)}
                placeholder="CTA label"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
            </div>
            <div>
              <label className="block font-semibold text-light-primary mb-1">Action on Click</label>
              <select
                value={posterCtaAction}
                onChange={(e) => setPosterCtaAction(e.target.value)}
                className="w-full h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              >
                <option value="scroll_enquiry">Open Enquiry Form</option>
                <option value="navigate_login">Open Registration / Login</option>
                <option value="open_video_preview">Open Classroom Preview</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-light-primary mb-1">Upload Image (PNG/JPG/WEBP) or Path</label>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => handleFileUpload(e.target.files?.[0], (d) => setPosterBase64(d))}
                className="block w-full text-[11px] mb-1.5"
              />
              <input
                type="text"
                value={posterImageUrl}
                onChange={(e) => setPosterImageUrl(e.target.value)}
                placeholder="/assets/..."
                className="w-full h-8 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Publishing...' : 'Add Poster to Carousel'}
            </button>
          </form>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-96 overflow-y-auto">
            {(publicSiteData?.posters || []).map((p) => (
              <div key={p.id} className="rounded-xl border border-light-outline-variant/70 p-3 bg-light-surface flex flex-col justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <SafeImage
                    src={p.imageUrl || IMAGES.respirationPoster}
                    alt={p.title}
                    className="w-16 h-16 rounded-lg object-cover shrink-0 border border-light-outline-variant/50"
                    fallbackText="ERI"
                  />
                  <div className="min-w-0">
                    <span className="text-[10px] font-mono text-light-secondary">{p.badge}</span>
                    <p className="font-bold text-light-primary truncate">{p.title}</p>
                    <p className="text-[11px] text-light-on-surface-variant line-clamp-2">{p.subtitle}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminPosterApi(p.id);
                    await refreshPublicSiteData();
                    showToast('Poster removed.');
                  }}
                  className="self-end text-[11px] font-semibold text-light-error hover:underline cursor-pointer"
                >
                  Delete Poster
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. COURSES */}
      {tab === 'courses' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form onSubmit={handleAddCourse} className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface">
            <h3 className="font-title text-sm font-bold text-light-primary">Add Academic Course</h3>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={courseTag}
                onChange={(e) => setCourseTag(e.target.value)}
                placeholder="Class Tag (e.g., Class 10)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={courseBoards}
                onChange={(e) => setCourseBoards(e.target.value)}
                placeholder="Boards (e.g., CBSE | ICSE)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
            </div>
            <input
              type="text"
              value={courseTitle}
              onChange={(e) => setCourseTitle(e.target.value)}
              placeholder="Course Title *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <input
              type="text"
              value={courseHighlights}
              onChange={(e) => setCourseHighlights(e.target.value)}
              placeholder="Highlights (comma separated)"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <textarea
              rows={2}
              value={courseOverview}
              onChange={(e) => setCourseOverview(e.target.value)}
              placeholder="Syllabus & batch overview"
              className="w-full p-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              Publish Course
            </button>
          </form>

          <div className="lg:col-span-7 space-y-2.5">
            {(publicSiteData?.courses || []).map((c) => (
              <div key={c.id} className="rounded-xl border border-light-outline-variant/70 p-3.5 bg-light-surface flex items-center justify-between gap-3">
                <div>
                  <span className="font-mono text-[10px] text-light-secondary font-bold">
                    {c.tag} • {c.boards}
                  </span>
                  <p className="font-bold text-light-primary">{c.title}</p>
                  <p className="text-[11px] text-light-on-surface-variant">{c.highlights.join(' • ')}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminCourseApi(c.id);
                    await refreshPublicSiteData();
                    showToast('Course removed.');
                  }}
                  className="text-[11px] font-semibold text-light-error hover:underline shrink-0 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. TEACHERS */}
      {tab === 'teachers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form onSubmit={handleAddTeacher} className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface">
            <h3 className="font-title text-sm font-bold text-light-primary">Add Verified Teacher Profile</h3>
            <input
              type="text"
              value={teacherName}
              onChange={(e) => setTeacherName(e.target.value)}
              placeholder="Teacher Name *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <input
              type="text"
              value={teacherRole}
              onChange={(e) => setTeacherRole(e.target.value)}
              placeholder="Role / Title"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <input
              type="text"
              value={teacherSubjects}
              onChange={(e) => setTeacherSubjects(e.target.value)}
              placeholder="Subjects & Classes"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <input
              type="text"
              value={teacherPhotoUrl}
              onChange={(e) => setTeacherPhotoUrl(e.target.value)}
              placeholder="Photo path (/assets/...)"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
            />
            <textarea
              rows={2}
              value={teacherBio}
              onChange={(e) => setTeacherBio(e.target.value)}
              placeholder="Short authentic bio"
              className="w-full p-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
            >
              Add Teacher
            </button>
          </form>

          <div className="lg:col-span-7 space-y-2.5">
            {(publicSiteData?.teachers || []).map((t) => (
              <div key={t.id} className="rounded-xl border border-light-outline-variant/70 p-3 bg-light-surface flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <SafeImage
                    src={t.photoUrl || IMAGES.chandSir}
                    alt={t.name}
                    className="w-12 h-12 rounded-full object-cover object-top border border-light-outline-variant"
                    fallbackText={t.name.slice(0, 2)}
                  />
                  <div>
                    <p className="font-bold text-light-primary">{t.name}</p>
                    <p className="text-[11px] text-light-secondary font-semibold">{t.role}</p>
                    <p className="text-[11px] text-light-on-surface-variant">{t.subjects}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminTeacherApi(t.id);
                    await refreshPublicSiteData();
                    showToast('Teacher removed.');
                  }}
                  className="text-[11px] font-semibold text-light-error hover:underline shrink-0 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6. VIDEOS */}
      {tab === 'videos' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form onSubmit={handleAddVideo} className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface">
            <h3 className="font-title text-sm font-bold text-light-primary">Add Classroom Preview Video</h3>
            <input
              type="text"
              value={videoTitle}
              onChange={(e) => setVideoTitle(e.target.value)}
              placeholder="Video Title *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={videoSubject}
                onChange={(e) => setVideoSubject(e.target.value)}
                placeholder="Subject"
                className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={videoClass}
                onChange={(e) => setVideoClass(e.target.value)}
                placeholder="Class"
                className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={videoDuration}
                onChange={(e) => setVideoDuration(e.target.value)}
                placeholder="Duration"
                className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={videoTeacher}
                onChange={(e) => setVideoTeacher(e.target.value)}
                placeholder="Teacher"
                className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <input
                type="text"
                value={videoThumb}
                onChange={(e) => setVideoThumb(e.target.value)}
                placeholder="Thumbnail path"
                className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest font-mono text-[11px]"
              />
            </div>
            <textarea
              rows={2}
              value={videoDesc}
              onChange={(e) => setVideoDesc(e.target.value)}
              placeholder="Lesson overview"
              className="w-full p-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer"
            >
              Add Video Preview
            </button>
          </form>

          <div className="lg:col-span-7 space-y-2.5">
            {(publicSiteData?.videos || []).map((v) => (
              <div key={v.id} className="rounded-xl border border-light-outline-variant/70 p-3 bg-light-surface flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <SafeImage
                    src={v.thumbnailUrl || IMAGES.smartBoardHeart}
                    alt={v.title}
                    className="w-20 h-12 rounded object-cover border border-light-outline-variant/60 shrink-0"
                    fallbackText="VID"
                  />
                  <div>
                    <p className="font-bold text-light-primary">{v.title}</p>
                    <p className="text-[11px] text-light-on-surface-variant">
                      {v.teacherName} • {v.subject} • {v.duration}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminVideoApi(v.id);
                    await refreshPublicSiteData();
                    showToast('Video removed.');
                  }}
                  className="text-[11px] font-semibold text-light-error hover:underline shrink-0 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 7. SCHEDULED ANNOUNCEMENTS & NOTICES */}
      {tab === 'announcements' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <form onSubmit={handleAddAnnouncement} className="lg:col-span-5 space-y-3 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface">
            <h3 className="font-title text-sm font-bold text-light-primary">
              Schedule Institute Announcement / Event
            </h3>
            <input
              type="text"
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Notice Title *"
              className="w-full h-9 px-3 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={annCategory}
                onChange={(e) => setAnnCategory(e.target.value)}
                placeholder="Category (Admissions / Exam)"
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              />
              <select
                value={annBranch}
                onChange={(e) => setAnnBranch(e.target.value)}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              >
                <option value="all">All ERI Branches</option>
                <option value="sobhan">Sobhan Branch</option>
                <option value="allalpatti">Allalpatti Branch</option>
                <option value="online-global">Global Online</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={annAudience}
                onChange={(e) => setAnnAudience(e.target.value as 'all' | 'student' | 'teacher' | 'public')}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              >
                <option value="all">All Users + Homepage</option>
                <option value="student">Students Only</option>
                <option value="teacher">Faculty Only</option>
                <option value="public">Public Visitors</option>
              </select>
              <select
                value={annPublishStatus}
                onChange={(e) => setAnnPublishStatus(e.target.value as 'published' | 'draft')}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
              >
                <option value="published">Published / Scheduled</option>
                <option value="draft">Save as Draft</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">Event Date</label>
                <input
                  type="date"
                  value={annEventDate}
                  onChange={(e) => setAnnEventDate(e.target.value)}
                  className="w-full h-8 px-2 rounded border border-light-outline-variant bg-light-surface-container-lowest"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">Publish At</label>
                <input
                  type="datetime-local"
                  value={annPublishAt}
                  onChange={(e) => setAnnPublishAt(e.target.value)}
                  className="w-full h-8 px-1.5 rounded border border-light-outline-variant bg-light-surface-container-lowest text-[10px]"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-0.5">Expires At</label>
                <input
                  type="datetime-local"
                  value={annExpiresAt}
                  onChange={(e) => setAnnExpiresAt(e.target.value)}
                  className="w-full h-8 px-1.5 rounded border border-light-outline-variant bg-light-surface-container-lowest text-[10px]"
                />
              </div>
            </div>
            <textarea
              rows={3}
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder="Announcement body & instructions *"
              className="w-full p-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest"
            />
            <div className="flex flex-wrap items-center gap-4 text-[11px]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={annPinned}
                  onChange={(e) => setAnnPinned(e.target.checked)}
                />
                <span>Pin to top</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={annNotifyEmail}
                  onChange={(e) => setAnnNotifyEmail(e.target.checked)}
                />
                <span>Send Resend email if configured</span>
              </label>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Publishing...' : 'Save & Schedule Notice'}
            </button>
          </form>

          <div className="lg:col-span-7 space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
            {scheduledNotices.map((a) => (
              <div key={a.announcementId} className="rounded-xl border border-light-outline-variant/70 p-3.5 bg-light-surface flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    {a.pinned && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold">PINNED</span>
                    )}
                    <span className="font-bold text-light-secondary">
                      {a.category} • {a.branchId.toUpperCase()} • {a.audience}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-light-surface-container text-light-primary uppercase">
                      {a.scheduleState}
                    </span>
                    {a.eventDate && <span className="text-light-on-surface-variant">Event: {a.eventDate}</span>}
                  </div>
                  <p className="font-bold text-light-primary">{a.title}</p>
                  <p className="text-[11px] text-light-on-surface-variant">{a.body}</p>
                </div>
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(a.whatsappShareText).catch(() => undefined);
                      showToast('WhatsApp announcement message copied.');
                    }}
                    className="px-2 py-1 rounded border border-light-outline-variant text-[10px] font-semibold cursor-pointer"
                  >
                    Copy WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await updateAnnouncementV2Api(a.announcementId, { pinned: !a.pinned });
                      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
                    }}
                    className="text-[10px] font-semibold text-light-primary hover:underline cursor-pointer"
                  >
                    {a.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteAnnouncementV2Api(a.announcementId);
                      await Promise.all([refreshPublicSiteData(), loadPhase7CmsData()]);
                      showToast('Notice archived.');
                    }}
                    className="text-[10px] font-semibold text-light-error hover:underline cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
            {(publicSiteData?.announcements || []).map((a) => (
              <div key={a.id} className="rounded-xl border border-light-outline-variant/40 p-3 bg-light-surface-container-low flex items-start justify-between gap-3">
                <div>
                  <span className="font-mono text-[10px] font-bold text-light-secondary">
                    Legacy Site Notice • {a.category} • {a.dateLabel}
                  </span>
                  <p className="font-bold text-light-primary">{a.title}</p>
                  <p className="text-[11px] text-light-on-surface-variant mt-0.5">{a.body}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminSiteAnnouncementApi(a.id);
                    await refreshPublicSiteData();
                    showToast('Notice deleted.');
                  }}
                  className="text-[11px] font-semibold text-light-error hover:underline shrink-0 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
