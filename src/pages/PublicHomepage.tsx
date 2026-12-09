import React, { useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { submitPublicEnquiry } from '../services/dbService';
import { submitPublicEnquiryApi, submitSampleTestApi } from '../services/apiService';
import {
  PublicSiteData,
  RouteId,
  SampleTestSubmitResponse,
  SiteCourseItem,
  SitePosterItem,
  SiteTeacherItem,
  SiteVideoItem,
} from '../types';

const FALLBACK_SITE_DATA: PublicSiteData = {
  branches: [
    {
      id: 'sobhan',
      name: 'Sobhan Branch',
      shortName: 'Sobhan (Deeh Tola), Darbhanga',
      address: 'Sobhan (Deeh Tola), Darbhanga, Bihar, India (846005)',
      timings: 'Mon–Thu & Sat: 5:00 AM – 10:00 PM • Fri: Open 24 Hours',
      mapsUrl: 'https://maps.app.goo.gl/HMUZv9h1hhWWo5X5A',
      phone: '+91 7319785754',
      badge: 'Headquarters • Est. 2020',
      accessibilityNote: '3-min drive from Manihas Kansi • Wheelchair-accessible entrance & parking',
      ratingLabel: '4.2★ (5 Google Reviews)',
    },
    {
      id: 'allalpatti',
      name: 'Allalpatti Branch',
      shortName: 'Allalpatti, Darbhanga',
      address: 'Allalpatti, near Paras Hospital wali gali, Darbhanga, Bihar, India',
      timings: 'Mon–Sat: 6:00 AM – 8:00 PM IST',
      mapsUrl:
        'https://www.google.com/maps/search/?api=1&query=Allalpatti+near+Paras+Hospital+wali+gali+Darbhanga+Bihar+India',
      phone: '+91 7319785754',
      badge: 'Darbhanga Smart Wing',
      accessibilityNote: 'Smart digital board classrooms near Paras Hospital wali gali',
      ratingLabel: '',
    },
  ],
  contact: {
    phonePrimary: '+91 7319785754',
    whatsappNumber: '917319785754',
    email: 'educationrevolution90@gmail.com',
    instagramUrl: '',
    youtubeUrl: '',
    facebookUrl: '',
    telegramUrl: '',
  },
  posters: [
    {
      id: 'poster-respiration',
      title: 'Respiration in Human — Class X 2027',
      subtitle: 'Concept-driven visual Biology lecture & board exam mastery by Chand Sir.',
      badge: 'Featured Batch • Class X 2027',
      imageUrl: IMAGES.respirationPoster,
      ctaLabel: 'Watch Preview',
      ctaAction: 'open_video_preview',
      ctaTarget: 'vid-respiration',
      accent: 'navy',
      sortOrder: 1,
    },
    {
      id: 'poster-crash-course',
      title: 'CBSE 2027 Class 10 Crash Course',
      subtitle: 'Science & Mathematics focused revision, NCERT drills, and weekly CBT practice tests.',
      badge: 'CBSE 2027 Prep',
      imageUrl: IMAGES.indiaMapClass,
      ctaLabel: 'Explore Course',
      ctaAction: 'open_course',
      ctaTarget: 'course-crash-10',
      accent: 'blue',
      sortOrder: 2,
    },
    {
      id: 'poster-bio-11-12',
      title: 'Class 11–12 Biology Wing',
      subtitle: 'Concepts, anatomical diagrams, smart board models & rigorous Board preparation.',
      badge: 'Senior Secondary',
      imageUrl: IMAGES.smartBoardHeart,
      ctaLabel: 'Explore Biology',
      ctaAction: 'open_course',
      ctaTarget: 'course-bio-11-12',
      accent: 'emerald',
      sortOrder: 3,
    },
  ],
  courses: [
    {
      id: 'course-found-4-10',
      tag: 'Classes 4–10',
      tagColor: 'blue',
      title: 'Foundation Program',
      boards: 'CBSE | ICSE',
      highlights: ['Mathematics, Science', 'Social Science, English', 'Weekly Chapter Assessments'],
      feeSummary: 'Contact branch desk for current batch fee',
      overview:
        'Structured multi-subject academic mentoring for Classes 4 to 10 building deep NCERT and ICSE conceptual clarity with smart board visual lessons.',
      scheduleNote: 'Offline batches at Sobhan (Deeh Tola) & Allalpatti + Online Digital Portal access',
      imageUrl: IMAGES.indiaMapClass,
      sortOrder: 1,
    },
    {
      id: 'course-bio-11-12',
      tag: 'Class 11–12',
      tagColor: 'green',
      title: 'Biology',
      boards: 'CBSE | Board & NEET Base',
      highlights: ['Concepts & Diagrams', 'Board Preparation', 'Human Physiology & Genetics'],
      feeSummary: 'Contact branch desk for current batch fee',
      overview:
        'Dedicated senior secondary Biology program led by Chand Sir covering NCERT line-by-line mastery, interactive human anatomy diagrams, and timed MCQ evaluation.',
      scheduleNote: 'Available at Sobhan & Allalpatti Branches + Digital Learning Notes & Videos',
      imageUrl: IMAGES.smartBoardHeart,
      sortOrder: 2,
    },
    {
      id: 'course-crash-10',
      tag: 'Class 10',
      tagColor: 'amber',
      title: 'CBSE 2027 Crash Course',
      boards: 'CBSE 2027 Board Focus',
      highlights: ['Science & Mathematics', 'Revision & Practice', 'Sample Paper & CBT Drills'],
      feeSummary: 'Contact branch desk for current batch fee',
      overview:
        'Targeted Class 10 board exam preparation focusing on high-weightage Science (including Respiration in Human & Life Processes) and Mathematics problem-solving.',
      scheduleNote: 'Morning & Evening batches across Darbhanga campuses with recorded video support',
      imageUrl: IMAGES.respirationPoster,
      sortOrder: 3,
    },
  ],
  teachers: [
    {
      id: 'teacher-chand',
      name: 'Chand Sir',
      role: 'Founder & Lead Biology Educator',
      subjects: 'Biology (Classes 11–12) • Class 10 Science',
      experience: 'Since 2020 at ERI Darbhanga',
      bio: 'Founder of Education Revolution Institute specializing in visual Human Physiology, Genetics, and NCERT Board Biology with interactive smart-board instruction.',
      photoUrl: IMAGES.chandSir,
      introNotes:
        'Focuses on visual diagram mastery—such as Human Heart double circulation and Respiratory pathways—so students retain mechanisms without rote memorization.',
      sortOrder: 1,
    },
    {
      id: 'teacher-yusuf',
      name: 'Yusuf sir',
      role: 'Senior Faculty — Foundation & Mathematics',
      subjects: 'Mathematics & Social Science (Classes 4–10)',
      experience: 'Foundation & Board Specialist',
      bio: 'Dedicated foundation mentor guiding Classes 4–10 CBSE and ICSE students through clear step-by-step Mathematics and interactive map-based learning.',
      photoUrl: IMAGES.indiaMapClass,
      introNotes:
        'Combines smart-board map illustrations and structured algebra/trigonometry practice sheets for steady score improvement.',
      sortOrder: 2,
    },
  ],
  videos: [
    {
      id: 'vid-respiration',
      title: 'Respiration in Human — Class X 2027 Preview',
      subject: 'Biology / Science',
      classLevel: 'Class 10',
      teacherName: 'Chand Sir',
      duration: '18:40',
      thumbnailUrl: IMAGES.respirationPoster,
      description:
        'Visual breakdown of human respiratory tract, alveoli gas exchange, aerobic vs anaerobic respiration, and ATP yield for Class X 2027 board preparation.',
      keyTopics: ['Nasal cavity to Alveoli pathway', 'Cellular respiration & ATP', 'Board exam diagram questions'],
      isFeaturedPreview: true,
      sortOrder: 1,
    },
    {
      id: 'vid-heart',
      title: 'Human Heart Structure & Four Chambers — Smart Board Class',
      subject: 'Biology',
      classLevel: 'Class 10–12',
      teacherName: 'Chand Sir',
      duration: '24:15',
      thumbnailUrl: IMAGES.smartBoardHeart,
      description:
        'Recorded smart-board classroom session covering Right & Left Atrium, Ventricles, Tricuspid/Mitral/Semilunar valves, Aorta, and Pulmonary circulation.',
      keyTopics: ['Four heart chambers & septum', 'Tricuspid & Mitral valve flow', 'Pulmonary vs Systemic circuit'],
      isFeaturedPreview: true,
      sortOrder: 2,
    },
    {
      id: 'vid-india-geo',
      title: 'India Geography & Foundation Classroom Session',
      subject: 'Social Science & Foundation',
      classLevel: 'Classes 4–10',
      teacherName: 'Yusuf sir',
      duration: '21:10',
      thumbnailUrl: IMAGES.indiaMapClass,
      description:
        'Interactive map-based smart board classroom session helping foundation students visualize Indian states, physical features, and key board map points.',
      keyTopics: ['Interactive India political & physical map', 'Board exam map-marking accuracy', 'Small-batch student Q&A'],
      isFeaturedPreview: false,
      sortOrder: 3,
    },
  ],
  announcements: [
    {
      id: 'ann-site-1',
      title: 'Admissions Open for 2026–27 Academic Session',
      category: 'Admissions Notice',
      dateLabel: 'Sobhan & Allalpatti',
      body: 'New batches open for Classes 4–10 Foundation (CBSE/ICSE), Class 11–12 Biology, and Class 10 CBSE 2027 Crash Course. Submit an enquiry or register online.',
      ctaLabel: 'Enquire Now',
    },
    {
      id: 'ann-site-2',
      title: 'Sobhan Campus Rated 4.2★ on Google Reviews',
      category: 'Verified Institute Rating',
      dateLabel: '4.2 / 5 (5 Reviews)',
      body: 'Located at Sobhan (Deeh Tola), Darbhanga (846005) — roughly a 3-minute drive from Manihas Kansi, with wheelchair-accessible entrance & parking.',
      ctaLabel: 'View on Maps',
    },
  ],
  sampleTestQuestions: [
    {
      id: 'sq-1',
      subject: 'Biology',
      classLevel: 'Class 10–12',
      prompt: 'Which valve prevents backflow of oxygenated blood from the Left Ventricle into the Left Atrium?',
      options: ['Tricuspid valve', 'Mitral (Bicuspid) valve', 'Pulmonary semilunar valve', 'Sinoatrial valve'],
    },
    {
      id: 'sq-2',
      subject: 'Biology',
      classLevel: 'Class 10',
      prompt: 'Where does aerobic breakdown of pyruvate into CO₂, water, and maximum ATP take place in human cells?',
      options: ['Cytoplasm', 'Alveoli', 'Mitochondria', 'Golgi apparatus'],
    },
    {
      id: 'sq-3',
      subject: 'Mathematics',
      classLevel: 'Class 10',
      prompt: 'If sin θ = 3/5 for an acute angle θ, what is the value of cos θ?',
      options: ['4/5', '3/4', '5/4', '2/5'],
    },
  ],
};

const HERO_SLIDES = [
  {
    id: 'slide-1',
    badge: 'Trusted Learning Since 2020',
    headlineTop: 'Learn Today.',
    headlineGold: 'Lead Tomorrow.',
    subtitle: 'Discover smarter learning with Education Revolution Institute.',
    imageUrl: IMAGES.respirationPoster,
    imageCaption: 'Respiration in Human — Class X 2027',
    videoId: 'vid-respiration',
  },
  {
    id: 'slide-2',
    badge: 'Real Classrooms • Darbhanga',
    headlineTop: 'Smart Boards.',
    headlineGold: 'Visual Clarity.',
    subtitle: 'Interactive Human Heart & Biology sessions taught live across Sobhan & Allalpatti.',
    imageUrl: IMAGES.smartBoardHeart,
    imageCaption: 'Human Heart Smart Board Classroom',
    videoId: 'vid-heart',
  },
  {
    id: 'slide-3',
    badge: 'Classes 4–10 Foundation',
    headlineTop: 'Strong Basics.',
    headlineGold: 'Confident Results.',
    subtitle: 'Small-batch mentoring across Science, Mathematics, English & Social Science.',
    imageUrl: IMAGES.indiaMapClass,
    imageCaption: 'Interactive Geography & Foundation Batch',
    videoId: 'vid-india-geo',
  },
];

const WHY_CHOOSE_ITEMS = [
  { icon: 'school', title: 'Experienced', subtitle: 'Teaching' },
  { icon: 'groups', title: 'Small Batch', subtitle: 'Learning' },
  { icon: 'tv', title: 'Smart Board', subtitle: 'Classrooms' },
  { icon: 'laptop_chromebook', title: 'Digital Learning', subtitle: 'Resources' },
  { icon: 'assignment_turned_in', title: 'Regular Practice', subtitle: '& Assessment' },
  { icon: 'favorite', title: 'Student-Focused', subtitle: 'Learning' },
];

export const PublicHomepage: React.FC = () => {
  const { publicSiteData, currentUser, openLogin, requestProtectedNavigation, navigate, showToast } = useApp();
  const siteData: PublicSiteData = useMemo(() => {
    if (!publicSiteData || typeof publicSiteData !== 'object') return FALLBACK_SITE_DATA;
    return {
      branches: Array.isArray(publicSiteData.branches) ? publicSiteData.branches : FALLBACK_SITE_DATA.branches,
      contact:
        publicSiteData.contact && typeof publicSiteData.contact === 'object'
          ? { ...FALLBACK_SITE_DATA.contact, ...publicSiteData.contact }
          : FALLBACK_SITE_DATA.contact,
      posters: Array.isArray(publicSiteData.posters) ? publicSiteData.posters : FALLBACK_SITE_DATA.posters,
      courses: Array.isArray(publicSiteData.courses) ? publicSiteData.courses : FALLBACK_SITE_DATA.courses,
      teachers: Array.isArray(publicSiteData.teachers) ? publicSiteData.teachers : FALLBACK_SITE_DATA.teachers,
      videos: Array.isArray(publicSiteData.videos) ? publicSiteData.videos : FALLBACK_SITE_DATA.videos,
      announcements: Array.isArray(publicSiteData.announcements)
        ? publicSiteData.announcements
        : FALLBACK_SITE_DATA.announcements,
      sampleTestQuestions: Array.isArray(publicSiteData.sampleTestQuestions)
        ? publicSiteData.sampleTestQuestions
        : FALLBACK_SITE_DATA.sampleTestQuestions,
      scheduledNotices: Array.isArray(publicSiteData.scheduledNotices) ? publicSiteData.scheduledNotices : [],
      cmsItems: Array.isArray(publicSiteData.cmsItems) ? publicSiteData.cmsItems : [],
      sectionVisibility: Array.isArray(publicSiteData.sectionVisibility) ? publicSiteData.sectionVisibility : [],
    };
  }, [publicSiteData]);

  // Responsive navigation & dropdowns
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [coursesDropdownOpen, setCoursesDropdownOpen] = useState(false);
  const [digitalDropdownOpen, setDigitalDropdownOpen] = useState(false);

  // Hero & Carousel state
  const [heroSlideIdx, setHeroSlideIdx] = useState(0);
  const [noticeIdx, setNoticeIdx] = useState(0);
  const posterRailRef = useRef<HTMLDivElement | null>(null);
  const [posterPage, setPosterPage] = useState(0);

  // Modals
  const [activePosterModal, setActivePosterModal] = useState<SitePosterItem | null>(null);
  const [activeCourseModal, setActiveCourseModal] = useState<SiteCourseItem | null>(null);
  const [allCoursesOpen, setAllCoursesOpen] = useState(false);
  const [teachersModalOpen, setTeachersModalOpen] = useState(false);
  const [activeTeacherIntro, setActiveTeacherIntro] = useState<SiteTeacherItem | null>(null);
  const [videosModalOpen, setVideosModalOpen] = useState(false);
  const [activeVideoPreview, setActiveVideoPreview] = useState<SiteVideoItem | null>(null);
  const [branchesModalOpen, setBranchesModalOpen] = useState(false);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | null>(null);

  // Auth/Registration Gate Modal
  const [gateModal, setGateModal] = useState<{ targetRoute: RouteId; label: string } | null>(null);

  // Interactive Sample Test state
  const [sampleOpen, setSampleOpen] = useState(false);
  const [sampleStep, setSampleStep] = useState<'intro' | 'quiz' | 'results'>('intro');
  const [sampleStudentName, setSampleStudentName] = useState('');
  const [sampleClass, setSampleClass] = useState('Class 10');
  const [sampleQIdx, setSampleQIdx] = useState(0);
  const [sampleAnswers, setSampleAnswers] = useState<Record<string, number>>({});
  const [sampleResult, setSampleResult] = useState<SampleTestSubmitResponse | null>(null);
  const [sampleSubmitting, setSampleSubmitting] = useState(false);

  // Enquiry Form state (matches screenshot + backend persistence)
  const [enquiryName, setEnquiryName] = useState('');
  const [enquiryGuardian, setEnquiryGuardian] = useState('');
  const [enquiryPhone, setEnquiryPhone] = useState('');
  const [enquiryClass, setEnquiryClass] = useState('Classes 4–10 Foundation Program');
  const [enquiryBoard, setEnquiryBoard] = useState('CBSE');
  const [enquiryOtherBoard, setEnquiryOtherBoard] = useState('');
  const [enquiryBranch, setEnquiryBranch] = useState('Sobhan Branch');
  const [enquiryDistrict, setEnquiryDistrict] = useState('Darbhanga');
  const [enquiryState, setEnquiryState] = useState('Bihar');
  const [enquiryCity, setEnquiryCity] = useState('');
  const [enquiryCountry, setEnquiryCountry] = useState('');
  const [enquirySubjects, setEnquirySubjects] = useState<string[]>(['Biology']);
  const [enquiryMessage, setEnquiryMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);
  const [submittedDuplicate, setSubmittedDuplicate] = useState(false);

  const [openFaqId, setOpenFaqId] = useState<string | null>(null);

  const activeHero = HERO_SLIDES[heroSlideIdx] || HERO_SLIDES[0];

  const isSectionVisible = (key: string): boolean => {
    const list = siteData.sectionVisibility;
    if (!list || list.length === 0) return true;
    const found = list.find((s) => s.sectionKey === key);
    return found ? found.visible : true;
  };

  const visibleNotices = useMemo(() => {
    const rawSched = Array.isArray(siteData.scheduledNotices) ? siteData.scheduledNotices : [];
    const rawAnn = Array.isArray(siteData.announcements) ? siteData.announcements : [];
    const sched = rawSched.map((n) => ({
      id: n.announcementId,
      title: n.title,
      category: n.category,
      dateLabel: n.eventDate ? `Event ${n.eventDate}` : n.branchId === 'all' ? 'All Branches' : n.branchId.toUpperCase(),
      body: n.body,
      ctaLabel: n.ctaLabel || 'Enquire Now',
      pinned: n.pinned,
    }));
    const combined = [...sched, ...rawAnn.map((a) => ({ ...a, pinned: false }))];
    return combined.length > 0 ? combined : FALLBACK_SITE_DATA.announcements.map((a) => ({ ...a, pinned: false }));
  }, [siteData.scheduledNotices, siteData.announcements]);

  const activeNotice = visibleNotices[noticeIdx % visibleNotices.length];

  const cmsItems = siteData.cmsItems || [];
  const cmsEvents = cmsItems.filter((i) => i.sectionType === 'event' && i.published);
  const cmsGallery = cmsItems.filter((i) => i.sectionType === 'gallery' && i.published);
  const cmsFaqs = cmsItems.filter((i) => i.sectionType === 'faq' && i.published);
  const cmsLinks = cmsItems.filter((i) => i.sectionType === 'important_link' && i.published);
  const cmsTestimonials = cmsItems.filter((i) => i.sectionType === 'testimonial' && i.published);

  const scrollTo = (id: string) => {
    setMobileMenuOpen(false);
    setCoursesDropdownOpen(false);
    setDigitalDropdownOpen(false);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleProtectedResource = (target: RouteId, label: string) => {
    setMobileMenuOpen(false);
    setDigitalDropdownOpen(false);
    const allowedNow = requestProtectedNavigation(target);
    if (allowedNow) {
      return;
    }
    setGateModal({ targetRoute: target, label });
  };

  const handlePosterCta = (poster: SitePosterItem) => {
    setActivePosterModal(null);
    if (poster.ctaAction === 'open_video_preview') {
      const vid = siteData.videos.find((v) => v.id === poster.ctaTarget) || siteData.videos[0];
      if (vid) setActiveVideoPreview(vid);
      else setVideosModalOpen(true);
      return;
    }
    if (poster.ctaAction === 'open_course') {
      const crs = siteData.courses.find((c) => c.id === poster.ctaTarget) || siteData.courses[0];
      if (crs) setActiveCourseModal(crs);
      else setAllCoursesOpen(true);
      return;
    }
    if (poster.ctaAction === 'navigate_login') {
      openLogin('register');
      return;
    }
    if (poster.ctaTarget) {
      setEnquiryClass(poster.ctaTarget);
    }
    scrollTo('enquiry');
  };

  const scrollPosterRail = (direction: -1 | 1) => {
    const rail = posterRailRef.current;
    if (!rail) return;
    const step = Math.max(260, rail.clientWidth * 0.72);
    rail.scrollBy({ left: direction * step, behavior: 'smooth' });
    const totalPages = Math.max(1, Math.ceil(siteData.posters.length / 3));
    setPosterPage((prev) => (prev + direction + totalPages) % totalPages);
  };

  const handleCopyAddress = async (text: string, branchName: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${branchName} address.`);
    } catch {
      showToast(`Address: ${text}`);
    }
  };

  const toggleEnquirySubject = (subj: string) => {
    setEnquirySubjects((prev) => (prev.includes(subj) ? prev.filter((s) => s !== subj) : [...prev, subj]));
  };

  const handleEnquirySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!enquiryName.trim() || enquiryPhone.trim().replace(/\D/g, '').length < 6) {
      showToast('Please enter your name and a valid mobile number.');
      return;
    }
    if (enquiryBoard === 'Other' && !enquiryOtherBoard.trim()) {
      showToast('Please specify your school board.');
      return;
    }
    setSubmitting(true);
    try {
      const isOnline = enquiryBranch.toLowerCase().includes('online');
      const studyMode = isOnline ? ('Online / International' as const) : ('Offline Classroom' as const);

      const apiRes = await submitPublicEnquiryApi({
        studentName: enquiryName.trim(),
        guardianName: enquiryGuardian.trim() || undefined,
        phone: enquiryPhone.trim(),
        program: enquiryClass,
        board: enquiryBoard,
        otherBoard: enquiryBoard === 'Other' ? enquiryOtherBoard.trim() : undefined,
        district: isOnline ? undefined : enquiryDistrict.trim() || undefined,
        state: isOnline ? undefined : enquiryState.trim() || undefined,
        city: isOnline ? enquiryCity.trim() || undefined : undefined,
        country: isOnline ? enquiryCountry.trim() || undefined : undefined,
        subjects: enquirySubjects,
        message: enquiryMessage.trim(),
        branchName: enquiryBranch,
        studyMode,
      });

      if (currentUser?.role === 'admin' || currentUser?.role === 'branch_manager') {
        void submitPublicEnquiry({
          studentName: enquiryName.trim(),
          phone: enquiryPhone.trim(),
          program: `${enquiryClass} (${enquiryBoard === 'Other' ? enquiryOtherBoard.trim() : enquiryBoard})`,
          branchName: enquiryBranch,
          studyMode,
        }).catch(() => {});
      }

      setSubmittedRef(apiRes.enquiryId);
      setSubmittedDuplicate(Boolean(apiRes.duplicateDetected || apiRes.deduplicated));
      showToast(
        apiRes.duplicateDetected || apiRes.deduplicated
          ? `Enquiry recorded (${apiRes.enquiryId}). We noticed a prior enquiry with this contact — our team will follow up.`
          : `Enquiry submitted! Reference: ${apiRes.enquiryId}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit enquiry. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartSampleQuiz = () => {
    setSampleOpen(true);
    setSampleStep('quiz');
    setSampleQIdx(0);
    setSampleAnswers({});
    setSampleResult(null);
  };

  const handleSubmitSampleQuiz = async () => {
    if (sampleSubmitting) return;
    setSampleSubmitting(true);
    try {
      const res = await submitSampleTestApi({
        studentName: sampleStudentName.trim() || currentUser?.displayName || 'Guest Scholar',
        classLevel: sampleClass,
        answers: sampleAnswers,
      });
      setSampleResult(res);
      setSampleStep('results');
      showToast(`Sample Test graded: ${res.score}/${res.maxScore} (${res.percentage}%)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to grade sample test.');
    } finally {
      setSampleSubmitting(false);
    }
  };

  const configuredSocials = useMemo(() => {
    const items: Array<{ label: string; url: string; icon: string }> = [];
    if (siteData.contact.youtubeUrl) items.push({ label: 'YouTube', url: siteData.contact.youtubeUrl, icon: 'smart_display' });
    if (siteData.contact.instagramUrl) items.push({ label: 'Instagram', url: siteData.contact.instagramUrl, icon: 'photo_camera' });
    if (siteData.contact.facebookUrl) items.push({ label: 'Facebook', url: siteData.contact.facebookUrl, icon: 'public' });
    if (siteData.contact.telegramUrl) items.push({ label: 'Telegram', url: siteData.contact.telegramUrl, icon: 'send' });
    return items;
  }, [siteData.contact]);

  const sampleQuestions = siteData.sampleTestQuestions;
  const activeSampleQ = sampleQuestions[sampleQIdx];

  return (
    <div id="top" className="min-h-screen bg-[#F5F7FB] text-[#0F2342] overflow-x-hidden">
      {/* =====================================================================
          1. STICKY HEADER BAR
         ===================================================================== */}
      <header className="sticky top-0 z-40 bg-[#0A1F44] text-white border-b border-white/10 shadow-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-[72px] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => scrollTo('top')}
            className="flex items-center gap-3 text-left cursor-pointer shrink-0"
          >
            <SafeImage
              src={IMAGES.logo}
              alt="Education Revolution Institute Logo"
              className="w-11 h-11 rounded-lg object-contain bg-[#F7F6F2] p-0.5 shadow-sm shrink-0"
              fallbackText="ERI"
            />
            <div>
              <div className="flex items-baseline gap-1.5">
                <span className="font-display text-lg font-extrabold tracking-tight text-white">ERI</span>
                <span className="hidden sm:inline text-white/30">|</span>
                <span className="hidden sm:inline font-title text-sm font-bold text-white leading-none">
                  Education Revolution Institute
                </span>
              </div>
              <p className="text-[11px] italic text-[#FACC15] font-medium leading-tight">Shape Your Future Today</p>
            </div>
          </button>

          {/* Desktop Navigation */}
          <nav className="hidden lg:flex items-center gap-1 text-[13px] font-label font-medium">
            <button
              type="button"
              onClick={() => scrollTo('top')}
              className="px-3 py-1.5 rounded-md bg-[#1D4ED8] text-white font-semibold cursor-pointer"
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => scrollTo('why-eri')}
              className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              About Us
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setCoursesDropdownOpen((v) => !v);
                  setDigitalDropdownOpen(false);
                }}
                className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Courses</span>
                <span className="material-symbols-outlined text-base">expand_more</span>
              </button>
              {coursesDropdownOpen && (
                <div className="absolute left-0 mt-2 w-64 rounded-xl bg-white text-[#0A1F44] shadow-xl border border-slate-200 p-2 z-50">
                  {siteData.courses.map((course) => (
                    <button
                      key={course.id}
                      type="button"
                      onClick={() => {
                        setCoursesDropdownOpen(false);
                        setActiveCourseModal(course);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-100 text-xs font-semibold flex items-center justify-between cursor-pointer"
                    >
                      <span>{course.title}</span>
                      <span className="text-[10px] text-blue-700 font-mono">{course.tag}</span>
                    </button>
                  ))}
                  <div className="border-t border-slate-200 mt-1 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setCoursesDropdownOpen(false);
                        scrollTo('courses');
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-blue-50 text-xs font-bold text-[#0A1F44] cursor-pointer"
                    >
                      View Courses Section →
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => scrollTo('educators')}
              className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              Our Teachers
            </button>
            <button
              type="button"
              onClick={() => scrollTo('classroom')}
              className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              Classroom
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setDigitalDropdownOpen((v) => !v);
                  setCoursesDropdownOpen(false);
                }}
                className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Digital Learning</span>
                <span className="material-symbols-outlined text-base">expand_more</span>
              </button>
              {digitalDropdownOpen && (
                <div className="absolute left-0 mt-2 w-60 rounded-xl bg-white text-[#0A1F44] shadow-xl border border-slate-200 p-2 z-50">
                  {[
                    { route: 'videos' as RouteId, label: 'Video Lectures', icon: 'play_circle' },
                    { route: 'library' as RouteId, label: 'Study Notes', icon: 'menu_book' },
                    { route: 'exam' as RouteId, label: 'Online Tests', icon: 'quiz' },
                    { route: 'student' as RouteId, label: 'My Progress', icon: 'trending_up' },
                    { route: 'science-lab' as RouteId, label: 'Virtual Science Lab', icon: 'science' },
                  ].map((item) => (
                    <button
                      key={item.route}
                      type="button"
                      onClick={() => handleProtectedResource(item.route, item.label)}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-100 text-xs font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-base text-blue-700">{item.icon}</span>
                      <span>{item.label}</span>
                    </button>
                  ))}
                  <div className="border-t border-slate-200 mt-1 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setDigitalDropdownOpen(false);
                        scrollTo('sample-test');
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-amber-50 text-xs font-bold text-amber-800 cursor-pointer"
                    >
                      Try Free Sample Test →
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => scrollTo('branches')}
              className="px-3 py-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              Contact
            </button>
          </nav>

          {/* Header Actions */}
          <div className="flex items-center gap-2">
            {currentUser ? (
              <button
                type="button"
                onClick={() =>
                  navigate(
                    currentUser.role === 'admin'
                      ? 'admin'
                      : currentUser.role === 'teacher'
                      ? 'teacher'
                      : currentUser.role === 'international_student'
                      ? 'international'
                      : 'student'
                  )
                }
                className="px-3.5 min-h-[40px] rounded-lg bg-[#FACC15] text-[#0A1F44] font-label text-xs sm:text-sm font-bold hover:bg-[#F59E0B] transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">dashboard</span>
                <span>Open Portal</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openLogin('signin')}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-lg border border-white/25 text-white font-label text-xs sm:text-sm font-semibold hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <span className="material-symbols-outlined text-base">person</span>
                  <span>Login</span>
                </button>
                <button
                  type="button"
                  onClick={() => openLogin('register')}
                  className="px-3.5 sm:px-4 min-h-[40px] rounded-lg bg-[#FACC15] text-[#0A1F44] font-label text-xs sm:text-sm font-bold hover:bg-[#F59E0B] transition-colors cursor-pointer"
                >
                  Register Now
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle Menu"
              className="lg:hidden min-w-[44px] min-h-[44px] rounded-lg border border-white/20 flex items-center justify-center text-white cursor-pointer"
            >
              <span className="material-symbols-outlined">{mobileMenuOpen ? 'close' : 'menu'}</span>
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Navigation Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden bg-[#0D2754] border-t border-white/10 px-4 py-4 space-y-2 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => scrollTo('top')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Home
              </button>
              <button
                type="button"
                onClick={() => scrollTo('why-eri')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                About Us
              </button>
              <button
                type="button"
                onClick={() => scrollTo('courses')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Courses
              </button>
              <button
                type="button"
                onClick={() => scrollTo('educators')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Our Teachers
              </button>
              <button
                type="button"
                onClick={() => scrollTo('classroom')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Classroom
              </button>
              <button
                type="button"
                onClick={() => scrollTo('digital-hub')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Digital Learning
              </button>
              <button
                type="button"
                onClick={() => scrollTo('branches')}
                className="min-h-[44px] px-3 rounded-lg bg-white/10 text-left font-semibold cursor-pointer"
              >
                Branches &amp; Contact
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  openLogin('signin');
                }}
                className="min-h-[44px] px-3 rounded-lg bg-[#FACC15] text-[#0A1F44] text-left font-bold cursor-pointer"
              >
                Portal Login
              </button>
            </div>
          </div>
        )}
      </header>

      {/* =====================================================================
          2. HERO BANNER (Clean Coded Navy Gradient + Real Teacher/Poster Media)
         ===================================================================== */}
      <section className="relative bg-gradient-to-br from-[#071A3C] via-[#0B2A63] to-[#0A1F44] text-white overflow-hidden pb-16 sm:pb-20 pt-8 sm:pt-12">
        {/* Decorative subtle scientific vector accents */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'radial-gradient(circle at 20% 25%, rgba(56,189,248,0.28), transparent 45%), radial-gradient(circle at 80% 70%, rgba(250,204,21,0.18), transparent 40%)',
          }}
        />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            {/* Left Copy */}
            <div className="lg:col-span-6 space-y-5 text-center lg:text-left">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#FACC15] text-[#0A1F44] font-label text-xs font-extrabold shadow-sm">
                <span className="material-symbols-outlined text-sm">emoji_events</span>
                <span>{activeHero.badge}</span>
              </div>

              <h1 className="font-display text-4xl sm:text-5xl lg:text-[56px] font-extrabold leading-[1.08] tracking-tight">
                <span className="block text-white">{activeHero.headlineTop}</span>
                <span className="block text-[#FACC15]">{activeHero.headlineGold}</span>
              </h1>

              <p className="text-base sm:text-lg text-slate-200 max-w-xl mx-auto lg:mx-0 leading-relaxed">
                {activeHero.subtitle}
              </p>

              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => scrollTo('courses')}
                  className="px-6 min-h-[46px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-sm font-bold hover:bg-[#F59E0B] transition-colors inline-flex items-center gap-2 shadow-md cursor-pointer"
                >
                  <span>Explore Courses</span>
                  <span className="material-symbols-outlined text-base">arrow_forward</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVideosModalOpen(true)}
                  className="px-5 min-h-[46px] rounded-xl border border-white/35 bg-white/10 text-white font-label text-sm font-semibold hover:bg-white/20 transition-colors inline-flex items-center gap-2 cursor-pointer"
                >
                  <span>Watch Classroom</span>
                  <span className="material-symbols-outlined text-lg">play_circle</span>
                </button>
              </div>

              {/* Hero Slide Pagination Dots */}
              <div className="flex items-center justify-center lg:justify-start gap-2 pt-2">
                {HERO_SLIDES.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Hero slide ${idx + 1}`}
                    onClick={() => setHeroSlideIdx(idx)}
                    className={`h-2.5 rounded-full transition-all cursor-pointer ${
                      heroSlideIdx === idx ? 'w-7 bg-[#FACC15]' : 'w-2.5 bg-white/40 hover:bg-white/70'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* Right Featured Poster / Classroom Preview */}
            <div className="lg:col-span-6">
              <div className="relative rounded-2xl overflow-hidden border border-white/20 shadow-2xl bg-[#071630] aspect-[16/10]">
                <SafeImage
                  src={activeHero.imageUrl}
                  alt={activeHero.imageCaption}
                  className="w-full h-full object-cover object-center"
                  fallbackText="ERI Featured Session"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#071630]/85 via-transparent to-transparent pointer-events-none" />
                <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between gap-3">
                  <div>
                    <span className="inline-block px-2.5 py-0.5 rounded bg-[#DC2626] text-white font-label text-[10px] font-bold uppercase tracking-wider mb-1">
                      Class Preview
                    </span>
                    <p className="font-title text-sm sm:text-base font-bold text-white">{activeHero.imageCaption}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const vid =
                        siteData.videos.find((v) => v.id === activeHero.videoId) || siteData.videos[0] || null;
                      if (vid) setActiveVideoPreview(vid);
                      else setVideosModalOpen(true);
                    }}
                    className="px-3.5 min-h-[42px] rounded-xl bg-white/15 hover:bg-white/25 backdrop-blur border border-white/30 text-white font-label text-xs font-semibold inline-flex items-center gap-2 shrink-0 cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-full bg-white text-[#0A1F44] flex items-center justify-center">
                      <span className="material-symbols-outlined text-base">play_arrow</span>
                    </span>
                    <span>Watch Preview</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =====================================================================
          3. TRUST STRIP (Floating 5-pillar card)
         ===================================================================== */}
      <section className="relative z-10 -mt-10 px-4 sm:px-6 lg:px-8">
        <div className="max-w-6xl mx-auto rounded-2xl bg-white border border-slate-200/80 shadow-lg px-4 py-4 sm:py-5">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 divide-y sm:divide-y-0 lg:divide-x divide-slate-200">
            {[
              { icon: 'calendar_month', color: 'text-blue-600 bg-blue-50', top: 'Established', bottom: '2020' },
              { icon: 'military_tech', color: 'text-amber-600 bg-amber-50', top: '6 Years', bottom: 'of Excellence' },
              { icon: 'menu_book', color: 'text-indigo-600 bg-indigo-50', top: 'CBSE & ICSE', bottom: 'Learning' },
              { icon: 'groups', color: 'text-sky-700 bg-sky-50', top: 'Experienced', bottom: 'Teachers' },
              {
                icon: 'apartment',
                color: 'text-blue-700 bg-blue-50',
                top: 'Two Branches',
                bottom: 'Darbhanga',
                onClick: () => scrollTo('branches'),
              },
            ].map((item) => (
              <button
                key={item.top}
                type="button"
                onClick={item.onClick}
                className={`flex items-center justify-center sm:justify-start lg:justify-center gap-3 px-3 py-1.5 text-left ${
                  item.onClick ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
                }`}
              >
                <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.color}`}>
                  <span className="material-symbols-outlined text-xl">{item.icon}</span>
                </span>
                <div>
                  <p className="font-title text-xs sm:text-sm font-bold text-[#0A1F44] leading-tight">{item.top}</p>
                  <p className="text-[11px] font-medium text-slate-600 leading-tight">{item.bottom}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* =====================================================================
          4. POSTER GALLERY CAROUSEL ("Explore What's Happening at ERI")
         ===================================================================== */}
      {isSectionVisible('posters') && (
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-10 space-y-6">
        <div className="text-center space-y-1.5">
          <div className="flex items-center justify-center gap-3">
            <span className="h-0.5 w-8 bg-[#FACC15] rounded-full hidden sm:block" />
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0A1F44]">
              Explore What&apos;s Happening at <span className="text-[#D97706]">ERI</span>
            </h2>
            <span className="h-0.5 w-8 bg-[#FACC15] rounded-full hidden sm:block" />
          </div>
          <p className="text-xs sm:text-sm text-slate-600">
            Discover our latest courses, special batches and educational announcements.
          </p>
        </div>

        <div className="relative">
          <button
            type="button"
            aria-label="Previous posters"
            onClick={() => scrollPosterRail(-1)}
            className="hidden md:flex absolute -left-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white border border-slate-200 shadow-md items-center justify-center text-[#0A1F44] hover:bg-slate-50 cursor-pointer"
          >
            <span className="material-symbols-outlined">chevron_left</span>
          </button>

          <div
            ref={posterRailRef}
            className="flex gap-4 overflow-x-auto pb-3 snap-x snap-mandatory scroll-smooth no-scrollbar"
          >
            {siteData.posters.map((poster) => (
              <div
                key={poster.id}
                onClick={() => setActivePosterModal(poster)}
                className="snap-start shrink-0 w-[235px] sm:w-[220px] lg:w-[215px] rounded-2xl overflow-hidden bg-gradient-to-b from-[#0D2C64] to-[#081A3B] text-white border border-slate-200 shadow-md hover:-translate-y-1 transition-all cursor-pointer flex flex-col justify-between"
              >
                <div className="relative h-36 bg-[#071630] overflow-hidden">
                  <SafeImage
                    src={poster.imageUrl || IMAGES.respirationPoster}
                    alt={poster.title}
                    className="w-full h-full object-cover"
                    fallbackText="ERI Poster"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#081A3B] via-transparent to-transparent" />
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-[#FACC15] text-[#0A1F44] font-label text-[10px] font-bold">
                    {poster.badge}
                  </span>
                </div>
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  <div>
                    <h3 className="font-title text-sm font-bold text-white leading-snug line-clamp-2">{poster.title}</h3>
                    <p className="text-[11px] text-slate-300 mt-1 line-clamp-2">{poster.subtitle}</p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePosterCta(poster);
                    }}
                    className="w-full min-h-[34px] rounded-lg bg-white/15 hover:bg-[#FACC15] hover:text-[#0A1F44] text-white font-label text-[11px] font-bold transition-colors cursor-pointer"
                  >
                    {poster.ctaLabel} →
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            aria-label="Next posters"
            onClick={() => scrollPosterRail(1)}
            className="hidden md:flex absolute -right-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white border border-slate-200 shadow-md items-center justify-center text-[#0A1F44] hover:bg-slate-50 cursor-pointer"
          >
            <span className="material-symbols-outlined">chevron_right</span>
          </button>
        </div>

        {/* Carousel dots */}
        <div className="flex items-center justify-center gap-2">
          {Array.from({ length: Math.max(1, Math.ceil(siteData.posters.length / 3)) }).map((_, idx) => (
            <button
              key={idx}
              type="button"
              aria-label={`Poster page ${idx + 1}`}
              onClick={() => {
                setPosterPage(idx);
                posterRailRef.current?.scrollTo({ left: idx * 540, behavior: 'smooth' });
              }}
              className={`h-2 rounded-full transition-all cursor-pointer ${
                posterPage === idx ? 'w-6 bg-[#1D4ED8]' : 'w-2 bg-slate-300'
              }`}
            />
          ))}
        </div>
      </section>
      )}

      {/* =====================================================================
          5. COURSES SECTION ("Find the Right Learning Path")
         ===================================================================== */}
      {isSectionVisible('courses') && (
      <section id="courses" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Intro */}
          <div className="lg:col-span-3 space-y-4">
            <h2 className="font-display text-3xl font-extrabold text-[#0A1F44] leading-tight">
              Find the Right Learning Path
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Structured academic learning designed for every stage of your educational journey.
            </p>
            <button
              type="button"
              onClick={() => setAllCoursesOpen(true)}
              className="px-5 min-h-[42px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] transition-colors inline-flex items-center gap-2 shadow-sm cursor-pointer"
            >
              <span>View All Courses</span>
              <span className="material-symbols-outlined text-base">arrow_forward</span>
            </button>
          </div>

          {/* Right Course Cards */}
          <div className="lg:col-span-9 grid grid-cols-1 md:grid-cols-3 gap-4">
            {siteData.courses.slice(0, 3).map((course) => {
              const badgeColor =
                course.tagColor === 'green'
                  ? 'bg-emerald-600 text-white'
                  : course.tagColor === 'amber'
                  ? 'bg-[#F59E0B] text-white'
                  : 'bg-[#1D4ED8] text-white';

              return (
                <div
                  key={course.id}
                  className="rounded-2xl bg-white border border-slate-200/90 shadow-sm overflow-hidden flex flex-col justify-between hover:shadow-md transition-shadow"
                >
                  <div>
                    <div className="px-4 pt-4 flex items-center justify-between gap-2">
                      <span className={`px-3 py-1 rounded-lg font-label text-[11px] font-bold ${badgeColor}`}>
                        {course.tag}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">{course.boards}</span>
                    </div>
                    <div className="p-4 space-y-3">
                      <h3 className="font-title text-base font-extrabold text-[#0A1F44] leading-snug">
                        {course.title}
                      </h3>
                      <div className="rounded-xl overflow-hidden h-28 bg-slate-100 border border-slate-200/70">
                        <SafeImage
                          src={course.imageUrl || IMAGES.smartBoardHeart}
                          alt={course.title}
                          className="w-full h-full object-cover"
                          fallbackText={course.title}
                        />
                      </div>
                      <ul className="space-y-1.5 text-xs text-slate-700">
                        {(Array.isArray(course.highlights) ? course.highlights : []).map((h) => (
                          <li key={h} className="flex items-start gap-1.5">
                            <span className="material-symbols-outlined text-sm text-emerald-600 mt-0.5 shrink-0">
                              check_circle
                            </span>
                            <span>{h}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <div className="px-4 pb-4 pt-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveCourseModal(course)}
                      className="flex-1 min-h-[40px] rounded-xl bg-[#0D3B8E] hover:bg-[#0A2D6E] text-white font-label text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>Explore Course</span>
                      <span className="material-symbols-outlined text-sm">arrow_forward</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      )}

      {/* =====================================================================
          6. TWO-COLUMN FEATURE SPLIT (Educators + Classroom Showcase)
         ===================================================================== */}
      {(isSectionVisible('teachers') || isSectionVisible('videos')) && (
      <section id="educators" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <div id="classroom" className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Learn from Dedicated Educators (Chand Sir authentic portrait) */}
          <div className="lg:col-span-5 rounded-2xl bg-gradient-to-br from-[#071A3C] to-[#0D2F6A] text-white p-6 relative overflow-hidden min-h-[260px] flex items-center shadow-lg">
            <div className="relative z-10 max-w-[62%] space-y-3">
              <h2 className="font-display text-2xl sm:text-[26px] font-extrabold leading-tight">
                Learn from <span className="text-[#FACC15]">Dedicated Educators</span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
                Experienced teachers who care about your success.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setTeachersModalOpen(true)}
                  className="px-4 min-h-[40px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Meet Our Teachers</span>
                  <span className="material-symbols-outlined text-sm">arrow_forward</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTeacherIntro(siteData.teachers[0] || FALLBACK_SITE_DATA.teachers[0])}
                  className="px-3.5 min-h-[40px] rounded-xl border border-white/30 bg-white/10 text-white font-label text-xs font-semibold hover:bg-white/20 cursor-pointer"
                >
                  Watch Introduction
                </button>
              </div>
            </div>
            <div className="absolute right-0 bottom-0 top-2 w-[44%] pointer-events-none flex items-end justify-end">
              <SafeImage
                src={IMAGES.chandSir}
                alt="Chand Sir — Founder & Senior Educator at Education Revolution Institute"
                className="h-full w-full object-cover object-top rounded-tl-3xl opacity-95"
                fallbackText="Chand Sir"
              />
            </div>
          </div>

          {/* Right: Experience Learning Beyond Books (Real Smart Board Human Heart Photo) */}
          <div className="lg:col-span-7 rounded-2xl bg-[#071A3C] text-white p-6 relative overflow-hidden min-h-[260px] flex flex-col justify-between shadow-lg">
            <SafeImage
              src={IMAGES.smartBoardHeart}
              alt="Real Smart Board Human Heart Classroom at Education Revolution Institute"
              className="absolute inset-0 w-full h-full object-cover opacity-55"
              fallbackText="ERI Smart Classroom"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#071A3C]/95 via-[#071A3C]/75 to-[#071A3C]/30 pointer-events-none" />

            <div className="relative z-10 max-w-md space-y-2.5">
              <h2 className="font-display text-2xl sm:text-[26px] font-extrabold leading-tight">
                Experience Learning Beyond Books
              </h2>
              <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
                Take a glimpse inside our classrooms and discover how we teach.
              </p>
            </div>

            <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 pt-6">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setVideosModalOpen(true)}
                  className="px-4 min-h-[40px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>View All Videos</span>
                  <span className="material-symbols-outlined text-sm">arrow_forward</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const heartVid =
                      siteData.videos.find((v) => v.id === 'vid-heart') || siteData.videos[0] || null;
                    if (heartVid) setActiveVideoPreview(heartVid);
                  }}
                  className="px-4 min-h-[40px] rounded-xl border border-white/30 bg-white/10 text-white font-label text-xs font-semibold hover:bg-white/20 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-base">play_circle</span>
                  <span>Smart Board Class</span>
                </button>
              </div>
              <span className="text-[11px] font-mono text-[#FACC15] bg-[#071630]/80 px-2.5 py-1 rounded-md border border-white/15">
                Real Darbhanga Classrooms
              </span>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* =====================================================================
          7. DIGITAL LEARNING HUB + AUTH GATE + INTERACTIVE SAMPLE TEST
         ===================================================================== */}
      <section id="digital-hub" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-5">
        <div className="rounded-2xl bg-white border border-slate-200/80 shadow-sm p-5 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            <div className="lg:col-span-3 space-y-2.5">
              <h2 className="font-display text-2xl font-extrabold text-[#0A1F44] leading-tight">
                Your Learning.
                <br />
                Your Pace. Your Future.
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Access learning resources and improve your academic performance.
              </p>
              <button
                type="button"
                onClick={() => handleProtectedResource('student', 'Student Portal')}
                className="px-4 min-h-[40px] rounded-xl bg-[#0A1F44] text-white font-label text-xs font-bold hover:bg-[#13336D] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Start Learning</span>
                <span className="material-symbols-outlined text-sm">arrow_forward</span>
              </button>
            </div>

            <div className="lg:col-span-9 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {[
                {
                  route: 'videos' as RouteId,
                  title: 'Video Lectures',
                  sub: 'Learn from experts',
                  icon: 'play_circle',
                  bg: 'from-[#1E6BFF] to-[#0E4FD6]',
                },
                {
                  route: 'library' as RouteId,
                  title: 'Study Notes',
                  sub: 'Get organized notes',
                  icon: 'menu_book',
                  bg: 'from-[#16A34A] to-[#15803D]',
                },
                {
                  route: 'exam' as RouteId,
                  title: 'Online Tests',
                  sub: 'Evaluate yourself',
                  icon: 'quiz',
                  bg: 'from-[#7C3AED] to-[#6D28D9]',
                },
                {
                  route: (currentUser?.role === 'international_student' ? 'international' : 'student') as RouteId,
                  title: 'My Progress',
                  sub: 'Track your growth',
                  icon: 'trending_up',
                  bg: 'from-[#FB923C] to-[#EA580C]',
                },
              ].map((card) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => handleProtectedResource(card.route, card.title)}
                  className={`rounded-2xl bg-gradient-to-br ${card.bg} text-white p-5 text-center space-y-2 shadow-sm hover:-translate-y-0.5 transition-all cursor-pointer flex flex-col items-center justify-center min-h-[126px]`}
                >
                  <span className="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
                    <span className="material-symbols-outlined text-lg">
                      {currentUser ? card.icon : 'lock'}
                    </span>
                  </span>
                  <div>
                    <p className="font-title text-sm font-extrabold">{card.title}</p>
                    <p className="text-[11px] text-white/85">{card.sub}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Interactive Sample Test Module */}
        {isSectionVisible('sample_test') && (
        <div
          id="sample-test"
          className="rounded-2xl bg-gradient-to-r from-[#0A1F44] to-[#13336D] text-white p-5 sm:p-6 shadow-md"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#FACC15] font-bold uppercase tracking-wider">
                <span className="material-symbols-outlined text-sm">fact_check</span>
                <span>Interactive Sample Test • Instant Server Grading</span>
              </div>
              <h3 className="font-display text-xl font-bold">
                Try a Free ERI Science &amp; Mathematics Assessment
              </h3>
              <p className="text-xs text-slate-200">
                Experience how ERI evaluates concept mastery with instant question-by-question explanations before you
                enroll.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              {!sampleOpen ? (
                <button
                  type="button"
                  onClick={handleStartSampleQuiz}
                  className="px-5 min-h-[42px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Start Sample Test</span>
                  <span className="material-symbols-outlined text-base">play_arrow</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setSampleOpen(false)}
                  className="px-4 min-h-[40px] rounded-xl border border-white/25 text-white font-label text-xs font-semibold hover:bg-white/10 cursor-pointer"
                >
                  Hide Test
                </button>
              )}
            </div>
          </div>

          {sampleOpen && (
            <div className="mt-5 rounded-xl bg-white text-[#0A1F44] p-5 space-y-4">
              {sampleStep === 'quiz' && activeSampleQ && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="px-2.5 py-0.5 rounded bg-blue-100 text-blue-900 font-bold">
                        Q{sampleQIdx + 1} of {sampleQuestions.length}
                      </span>
                      <span className="font-semibold text-slate-600">
                        {activeSampleQ.subject} • {activeSampleQ.classLevel}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <input
                        type="text"
                        value={sampleStudentName}
                        onChange={(e) => setSampleStudentName(e.target.value)}
                        placeholder="Your Name (optional)"
                        className="h-8 px-2.5 rounded border border-slate-300 text-xs w-40"
                      />
                      <select
                        value={sampleClass}
                        onChange={(e) => setSampleClass(e.target.value)}
                        className="h-8 px-2 rounded border border-slate-300 text-xs"
                      >
                        <option>Class 8</option>
                        <option>Class 10</option>
                        <option>Class 11–12</option>
                      </select>
                    </div>
                  </div>

                  <p className="font-title text-base font-bold text-[#0A1F44]">{activeSampleQ.prompt}</p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(Array.isArray(activeSampleQ.options) ? activeSampleQ.options : []).map((opt, oIdx) => {
                      const selected = sampleAnswers[activeSampleQ.id] === oIdx;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setSampleAnswers((prev) => ({ ...prev, [activeSampleQ.id]: oIdx }))}
                          className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-left text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                            selected
                              ? 'border-[#0A1F44] bg-blue-50 text-[#0A1F44]'
                              : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <span
                            className={`w-6 h-6 rounded-full flex items-center justify-center font-mono text-[11px] font-bold shrink-0 ${
                              selected ? 'bg-[#0A1F44] text-white' : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {String.fromCharCode(65 + oIdx)}
                          </span>
                          <span>{opt}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      disabled={sampleQIdx === 0}
                      onClick={() => setSampleQIdx((i) => Math.max(0, i - 1))}
                      className="px-4 min-h-[38px] rounded-lg border border-slate-300 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      ← Previous
                    </button>

                    <div className="flex gap-2">
                      {sampleQIdx < sampleQuestions.length - 1 ? (
                        <button
                          type="button"
                          onClick={() => setSampleQIdx((i) => Math.min(sampleQuestions.length - 1, i + 1))}
                          className="px-4 min-h-[38px] rounded-lg bg-[#0A1F44] text-white text-xs font-semibold cursor-pointer"
                        >
                          Next Question →
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={sampleSubmitting}
                          onClick={() => void handleSubmitSampleQuiz()}
                          className="px-5 min-h-[40px] rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                        >
                          {sampleSubmitting ? 'Grading...' : 'Submit & View Results'}
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}

              {sampleStep === 'results' && sampleResult && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 p-4">
                    <div>
                      <p className="text-xs font-mono text-slate-500">Attempt ID: {sampleResult.attemptId}</p>
                      <h4 className="font-display text-xl font-extrabold text-[#0A1F44]">
                        Score: {sampleResult.score} / {sampleResult.maxScore} ({sampleResult.percentage}%)
                      </h4>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleStartSampleQuiz}
                        className="px-4 min-h-[38px] rounded-lg border border-slate-300 text-xs font-semibold cursor-pointer"
                      >
                        Retake Sample Test
                      </button>
                      <button
                        type="button"
                        onClick={() => openLogin('register', 'exam')}
                        className="px-4 min-h-[38px] rounded-lg bg-[#FACC15] text-[#0A1F44] text-xs font-bold cursor-pointer"
                      >
                        Unlock Full CBT Tests →
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                    {sampleResult.results.map((r, idx) => (
                      <div
                        key={r.id}
                        className={`rounded-lg border p-3 text-xs space-y-1 ${
                          r.isCorrect ? 'border-emerald-200 bg-emerald-50/60' : 'border-rose-200 bg-rose-50/60'
                        }`}
                      >
                        <p className="font-bold text-[#0A1F44]">
                          Q{idx + 1}. {r.prompt}
                        </p>
                        <p>
                          Correct Answer: <strong>{r.options[r.correctIdx]}</strong>{' '}
                          {r.isCorrect ? '✓' : `• You selected: ${r.selectedIdx >= 0 ? r.options[r.selectedIdx] : 'Skipped'}`}
                        </p>
                        <p className="text-slate-600">{r.explanation}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        )}
      </section>

      {/* =====================================================================
          8. WHY STUDENTS CHOOSE EDUCATION REVOLUTION INSTITUTE
         ===================================================================== */}
      <section id="why-eri" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <div className="text-center">
          <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0A1F44]">
            Why Students Choose Education Revolution Institute
          </h2>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {WHY_CHOOSE_ITEMS.map((item) => (
            <div
              key={item.title}
              className="rounded-xl bg-white border border-slate-200/80 p-4 text-center space-y-2 shadow-xs"
            >
              <div className="w-11 h-11 rounded-xl bg-blue-50 text-[#0A1F44] mx-auto flex items-center justify-center">
                <span className="material-symbols-outlined text-2xl">{item.icon}</span>
              </div>
              <p className="font-title text-xs sm:text-sm font-bold text-[#0A1F44] leading-tight">
                {item.title}
                <br />
                {item.subtitle}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* =====================================================================
          8B. CMS SECTIONS: EVENTS, GALLERY, VERIFIED TESTIMONIALS, FAQS & LINKS
         ===================================================================== */}
      {((isSectionVisible('gallery') && cmsGallery.length > 0) ||
        (isSectionVisible('announcements') && cmsEvents.length > 0) ||
        (isSectionVisible('testimonials') && cmsTestimonials.length > 0) ||
        (isSectionVisible('faqs') && cmsFaqs.length > 0) ||
        (isSectionVisible('important_links') && cmsLinks.length > 0)) && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-8">
          {/* Campus Photo Gallery */}
          {isSectionVisible('gallery') && cmsGallery.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0A1F44]">
                  Darbhanga Campus &amp; Smart Classroom Gallery
                </h2>
                <button
                  type="button"
                  onClick={() => setVideosModalOpen(true)}
                  className="text-xs font-bold text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  Open Class Previews →
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {cmsGallery.map((g) => (
                  <div
                    key={g.itemId}
                    className="rounded-2xl overflow-hidden bg-white border border-slate-200/90 shadow-sm flex flex-col sm:flex-row"
                  >
                    <div className="sm:w-52 h-44 bg-[#071630] shrink-0">
                      <SafeImage
                        src={g.imageUrl || IMAGES.smartBoardHeart}
                        alt={g.title}
                        className="w-full h-full object-cover"
                        fallbackText="ERI Campus"
                      />
                    </div>
                    <div className="p-4 flex flex-col justify-center space-y-1.5">
                      {g.subtitle && (
                        <span className="text-[11px] font-mono font-bold text-blue-700">{g.subtitle}</span>
                      )}
                      <h3 className="font-title text-base font-extrabold text-[#0A1F44]">{g.title}</h3>
                      {g.body && <p className="text-xs text-slate-600 leading-relaxed">{g.body}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Upcoming Events & Academic Calendar */}
          {isSectionVisible('announcements') && cmsEvents.length > 0 && (
            <div className="space-y-4">
              <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0A1F44]">
                Upcoming Academic Events &amp; Seminars
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {cmsEvents.map((ev) => (
                  <div key={ev.itemId} className="rounded-xl bg-white border border-slate-200 p-4 space-y-2 shadow-xs">
                    <div className="flex items-center justify-between text-[11px] font-mono">
                      <span className="text-amber-700 font-bold">{ev.subtitle || 'Institute Event'}</span>
                      {ev.meta?.eventDate && <span className="text-slate-500">{String(ev.meta.eventDate)}</span>}
                    </div>
                    <h3 className="font-title text-sm font-extrabold text-[#0A1F44]">{ev.title}</h3>
                    {ev.body && <p className="text-xs text-slate-600 leading-relaxed">{ev.body}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Admin-Verified Testimonials Only (Zero Fabricated Quotes) */}
          {isSectionVisible('testimonials') && cmsTestimonials.length > 0 && (
            <div className="space-y-4">
              <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0A1F44]">
                Verified Student &amp; Parent Feedback
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {cmsTestimonials.map((t) => (
                  <div key={t.itemId} className="rounded-xl bg-white border border-slate-200 p-4 space-y-2 shadow-xs">
                    <p className="text-xs text-slate-700 italic leading-relaxed">&ldquo;{t.body}&rdquo;</p>
                    <p className="font-title text-xs font-bold text-[#0A1F44]">{t.title}</p>
                    {t.subtitle && <p className="text-[11px] text-slate-500">{t.subtitle}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* FAQs + Important Links Grid */}
          {((isSectionVisible('faqs') && cmsFaqs.length > 0) ||
            (isSectionVisible('important_links') && cmsLinks.length > 0)) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {isSectionVisible('faqs') && cmsFaqs.length > 0 && (
                <div className="lg:col-span-7 rounded-2xl bg-white border border-slate-200 p-5 space-y-3">
                  <h2 className="font-display text-lg font-extrabold text-[#0A1F44]">
                    Frequently Asked Questions
                  </h2>
                  <div className="divide-y divide-slate-200">
                    {cmsFaqs.map((faq) => {
                      const isOpen = openFaqId === faq.itemId;
                      return (
                        <div key={faq.itemId} className="py-2.5">
                          <button
                            type="button"
                            onClick={() => setOpenFaqId(isOpen ? null : faq.itemId)}
                            className="w-full flex items-center justify-between gap-2 text-left text-xs sm:text-sm font-bold text-[#0A1F44] cursor-pointer"
                          >
                            <span>{faq.title}</span>
                            <span className="material-symbols-outlined text-base shrink-0">
                              {isOpen ? 'expand_less' : 'expand_more'}
                            </span>
                          </button>
                          {isOpen && faq.body && (
                            <p className="mt-2 text-xs text-slate-600 leading-relaxed">{faq.body}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {isSectionVisible('important_links') && cmsLinks.length > 0 && (
                <div className="lg:col-span-5 rounded-2xl bg-white border border-slate-200 p-5 space-y-3">
                  <h2 className="font-display text-lg font-extrabold text-[#0A1F44]">
                    Important Portal Links
                  </h2>
                  <div className="space-y-2">
                    {cmsLinks.map((lnk) => (
                      <button
                        key={lnk.itemId}
                        type="button"
                        onClick={() => {
                          const target = lnk.linkUrl || '';
                          if (target.startsWith('#')) {
                            scrollTo(target.slice(1));
                          } else if (target.includes('science-lab')) {
                            handleProtectedResource('science-lab', lnk.title);
                          } else if (target.includes('exam')) {
                            handleProtectedResource('exam', lnk.title);
                          } else if (target.includes('login')) {
                            openLogin('signin');
                          } else {
                            scrollTo('enquiry');
                          }
                        }}
                        className="w-full rounded-xl bg-slate-50 hover:bg-blue-50 border border-slate-200 p-3 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                      >
                        <div>
                          <p className="text-xs font-bold text-[#0A1F44]">{lnk.title}</p>
                          {lnk.body && <p className="text-[11px] text-slate-600">{lnk.body}</p>}
                        </div>
                        <span className="material-symbols-outlined text-base text-[#1D4ED8] shrink-0">
                          arrow_forward
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
          9. BOTTOM SECTION: PHOTO-FREE BRANCH ADDRESSES + VERIFIED NOTICES + ENQUIRY
         ===================================================================== */}
      {isSectionVisible('branches') && (
      <section id="branches" className="bg-gradient-to-br from-[#071A3C] to-[#0D2B63] text-white py-12 mt-4">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Column A: Clean Photo-Free Branch Address Cards */}
          <div className="lg:col-span-5 space-y-4 flex flex-col justify-between">
            <div className="space-y-2">
              <h2 className="font-display text-2xl font-extrabold leading-tight">
                Learn With Us
                <br />
                <span className="text-[#FACC15]">Our Branches</span>
              </h2>
              <p className="text-xs text-slate-300">
                Two branches in Darbhanga to serve you better, plus live Global Online classes.
              </p>
            </div>

            <div className="space-y-3">
              {siteData.branches.map((branch) => (
                <div
                  key={branch.id}
                  className="rounded-xl bg-white text-[#0A1F44] p-4 space-y-2.5 shadow-md border border-slate-200"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-title text-base font-extrabold text-[#0A1F44]">{branch.name}</h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {branch.ratingLabel && (
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-bold">
                          {branch.ratingLabel}
                        </span>
                      )}
                      {branch.badge && (
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-800 font-label text-[10px] font-bold">
                          {branch.badge}
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="text-xs font-medium text-slate-700 flex items-start gap-1.5">
                    <span className="material-symbols-outlined text-base text-rose-600 shrink-0 mt-0.5">
                      location_on
                    </span>
                    <span>{branch.address}</span>
                  </p>

                  {branch.timings && (
                    <p className="text-[11px] font-mono text-slate-600">{branch.timings}</p>
                  )}

                  {branch.accessibilityNote && (
                    <p className="text-[11px] text-slate-500">{branch.accessibilityNote}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-100 text-xs">
                    <a
                      href={branch.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 min-h-[34px] rounded-lg bg-[#0A1F44] text-white font-label font-semibold inline-flex items-center gap-1 hover:bg-[#13336D]"
                    >
                      <span className="material-symbols-outlined text-sm">map</span>
                      <span>View on Google Maps</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyAddress(branch.address, branch.name)}
                      className="px-2.5 min-h-[34px] rounded-lg border border-slate-300 text-[#0A1F44] font-label font-semibold inline-flex items-center gap-1 hover:bg-slate-100 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-sm">content_copy</span>
                      <span>Copy</span>
                    </button>
                    {branch.phone ? (
                      <a
                        href={`tel:${branch.phone.replace(/[^\d+]/g, '')}`}
                        className="px-2.5 min-h-[34px] rounded-lg border border-blue-200 bg-blue-50 text-blue-900 font-label font-semibold inline-flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-sm">call</span>
                        <span>Call</span>
                      </a>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setBranchesModalOpen(true)}
              className="self-start px-4 min-h-[40px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Branch Directory &amp; Hours</span>
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </button>
          </div>

          {/* Column B: Verified Institute Updates & Google Rating (NO fabricated quotes) */}
          <div className="lg:col-span-3 rounded-2xl bg-white/10 border border-white/15 p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-wider text-[#FACC15] font-bold">
                  Institute Updates
                </span>
                <span className="px-2 py-0.5 rounded bg-white/15 font-mono text-[10px]">
                  Sobhan 4.2★ (5 Reviews)
                </span>
              </div>
              <div className="rounded-xl bg-white text-[#0A1F44] p-4 space-y-2.5 shadow-sm min-h-[190px] flex flex-col justify-between">
                <div className="space-y-1.5">
                  <span className="inline-block px-2 py-0.5 rounded bg-blue-50 text-blue-800 font-label text-[10px] font-bold">
                    {activeNotice.category} • {activeNotice.dateLabel}
                  </span>
                  <h3 className="font-title text-sm font-extrabold text-[#0A1F44]">{activeNotice.title}</h3>
                  <p className="text-xs text-slate-600 leading-relaxed">{activeNotice.body}</p>
                </div>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      if (activeNotice.ctaLabel.toLowerCase().includes('map')) {
                        window.open(siteData.branches[0]?.mapsUrl || 'https://maps.app.goo.gl/HMUZv9h1hhWWo5X5A', '_blank', 'noopener,noreferrer');
                      } else if (activeNotice.ctaLabel.toLowerCase().includes('register')) {
                        openLogin('register');
                      } else {
                        scrollTo('enquiry');
                      }
                    }}
                    className="text-xs font-bold text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    {activeNotice.ctaLabel} →
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Previous update"
                      onClick={() =>
                        setNoticeIdx((i) => (i - 1 + visibleNotices.length) % visibleNotices.length)
                      }
                      className="w-7 h-7 rounded bg-slate-100 hover:bg-slate-200 flex items-center justify-center cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-sm">chevron_left</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Next update"
                      onClick={() => setNoticeIdx((i) => (i + 1) % visibleNotices.length)}
                      className="w-7 h-7 rounded bg-slate-100 hover:bg-slate-200 flex items-center justify-center cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-sm">chevron_right</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#071630]/80 border border-white/10 p-3.5 text-xs space-y-1">
              <p className="font-bold text-[#FACC15]">Authentic Classroom Environment</p>
              <p className="text-slate-300 text-[11px] leading-relaxed">
                Every photo and announcement on this portal is verified by Education Revolution Institute administration.
              </p>
            </div>
          </div>

          {/* Column C: Enquiry & Contact Card (Yellow Card — NO QR CODE) */}
          <div
            id="enquiry"
            className="lg:col-span-4 rounded-2xl bg-[#FACC15] text-[#0A1F44] p-5 sm:p-6 shadow-lg flex flex-col justify-between gap-4"
          >
            <div>
              <h2 className="font-display text-xl font-extrabold leading-tight">
                Your Future Starts With the Right Guidance.
              </h2>
              <p className="text-xs font-medium text-[#0A1F44]/85 mt-1">
                Take the first step towards better learning.
              </p>
            </div>

            {submittedRef ? (
              <div className="rounded-xl bg-white p-4 space-y-3 border border-[#0A1F44]/15">
                <div className="flex items-center gap-2 text-emerald-700 font-bold text-sm">
                  <span className="material-symbols-outlined">check_circle</span>
                  <span>Enquiry Saved!</span>
                </div>
                <p className="text-xs text-slate-700">
                  Reference: <strong className="font-mono">{submittedRef}</strong>. Our coordinator at{' '}
                  <strong>{enquiryBranch}</strong> will contact <strong>{enquiryPhone}</strong>.
                </p>
                {submittedDuplicate && (
                  <div className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-2 text-[11px] text-amber-900">
                    Note: A prior enquiry or student record with this contact is already on file. Our counsellor has
                    flagged your follow-up priority.
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedRef(null);
                    setSubmittedDuplicate(false);
                    setEnquiryName('');
                    setEnquiryGuardian('');
                    setEnquiryPhone('');
                    setEnquiryMessage('');
                  }}
                  className="w-full min-h-[40px] rounded-lg bg-[#0A1F44] text-white text-xs font-bold cursor-pointer"
                >
                  Submit Another Enquiry
                </button>
              </div>
            ) : (
              <form onSubmit={handleEnquirySubmit} className="space-y-2.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={enquiryName}
                    onChange={(e) => setEnquiryName(e.target.value)}
                    placeholder="Student Name *"
                    className="h-10 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                  />
                  <input
                    type="tel"
                    required
                    value={enquiryPhone}
                    onChange={(e) => setEnquiryPhone(e.target.value)}
                    placeholder="Mobile Number *"
                    className="h-10 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                  />
                </div>
                <input
                  type="text"
                  value={enquiryGuardian}
                  onChange={(e) => setEnquiryGuardian(e.target.value)}
                  placeholder="Parent / Guardian Name (Optional)"
                  className="w-full h-9 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={enquiryClass}
                    onChange={(e) => setEnquiryClass(e.target.value)}
                    aria-label="Select Class"
                    className="h-10 px-2.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44]"
                  >
                    {siteData.courses.map((c) => (
                      <option key={c.id} value={`${c.tag} ${c.title}`}>
                        {c.tag} • {c.title}
                      </option>
                    ))}
                    <option value="International IGCSE / A-Level">International IGCSE / A-Level</option>
                  </select>
                  <select
                    value={enquiryBoard}
                    onChange={(e) => setEnquiryBoard(e.target.value)}
                    aria-label="Select Board"
                    className="h-10 px-2.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44]"
                  >
                    <option value="CBSE">CBSE</option>
                    <option value="ICSE">ICSE</option>
                    <option value="IGCSE / International">IGCSE / International</option>
                    <option value="Bihar Board">Bihar Board</option>
                    <option value="Other">Other Board (Specify)</option>
                  </select>
                </div>
                {enquiryBoard === 'Other' && (
                  <input
                    type="text"
                    required
                    value={enquiryOtherBoard}
                    onChange={(e) => setEnquiryOtherBoard(e.target.value)}
                    placeholder="Specify Board (e.g., IB, Cambridge A-Level, State Board)"
                    className="w-full h-9 px-3 rounded-lg bg-white border border-amber-400 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                  />
                )}
                <select
                  value={enquiryBranch}
                  onChange={(e) => setEnquiryBranch(e.target.value)}
                  aria-label="Select Preferred Branch"
                  className="w-full h-10 px-2.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44]"
                >
                  {siteData.branches.map((b) => (
                    <option key={b.id} value={b.name}>
                      {b.name} — {b.shortName}
                    </option>
                  ))}
                  <option value="Online / International Classroom">Online / International Classroom</option>
                </select>
                {enquiryBranch.toLowerCase().includes('online') ? (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={enquiryCity}
                      onChange={(e) => setEnquiryCity(e.target.value)}
                      placeholder="City (e.g., Dubai)"
                      className="h-9 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                    />
                    <input
                      type="text"
                      value={enquiryCountry}
                      onChange={(e) => setEnquiryCountry(e.target.value)}
                      placeholder="Country (e.g., UAE)"
                      className="h-9 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={enquiryDistrict}
                      onChange={(e) => setEnquiryDistrict(e.target.value)}
                      placeholder="District (Darbhanga)"
                      className="h-9 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                    />
                    <input
                      type="text"
                      value={enquiryState}
                      onChange={(e) => setEnquiryState(e.target.value)}
                      placeholder="State (Bihar)"
                      className="h-9 px-3 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                    />
                  </div>
                )}
                <div>
                  <p className="text-[11px] font-bold text-[#0A1F44]/85 mb-1">Subjects of Interest:</p>
                  <div className="flex flex-wrap gap-1.5">
                    {['Biology', 'Physics', 'Chemistry', 'Mathematics', 'Science', 'English'].map((subj) => {
                      const active = enquirySubjects.includes(subj);
                      return (
                        <button
                          key={subj}
                          type="button"
                          onClick={() => toggleEnquirySubject(subj)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer border transition-colors ${
                            active
                              ? 'bg-[#0A1F44] text-white border-[#0A1F44]'
                              : 'bg-white/90 text-[#0A1F44] border-amber-300 hover:bg-white'
                          }`}
                        >
                          {subj}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <textarea
                  rows={2}
                  value={enquiryMessage}
                  onChange={(e) => setEnquiryMessage(e.target.value)}
                  placeholder="Your Message (batch timing, subjects, questions)"
                  className="w-full p-2.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-[#0A1F44] placeholder:text-slate-400"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[42px] rounded-xl bg-[#0A1F44] text-white font-label text-xs font-bold hover:bg-[#13336D] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>{submitting ? 'Submitting Enquiry...' : 'Submit Enquiry'}</span>
                  <span className="material-symbols-outlined text-sm">arrow_forward</span>
                </button>
              </form>
            )}

            {/* Direct Verified Contact Actions (Replaces QR code cleanly) */}
            <div className="pt-2 border-t border-[#0A1F44]/15 grid grid-cols-3 gap-2 text-[11px] font-bold">
              <a
                href={`https://wa.me/${siteData.contact.whatsappNumber}?text=${encodeURIComponent(
                  'Hello Education Revolution Institute, I would like admission details.'
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[38px] rounded-lg bg-emerald-700 text-white flex items-center justify-center gap-1 hover:bg-emerald-800"
              >
                <span className="material-symbols-outlined text-sm">chat</span>
                <span>WhatsApp</span>
              </a>
              <a
                href={`tel:${siteData.contact.phonePrimary.replace(/[^\d+]/g, '')}`}
                className="min-h-[38px] rounded-lg bg-white text-[#0A1F44] flex items-center justify-center gap-1 hover:bg-slate-100"
              >
                <span className="material-symbols-outlined text-sm">call</span>
                <span>Call Desk</span>
              </a>
              <a
                href={`mailto:${siteData.contact.email}`}
                className="min-h-[38px] rounded-lg bg-white text-[#0A1F44] flex items-center justify-center gap-1 hover:bg-slate-100"
              >
                <span className="material-symbols-outlined text-sm">mail</span>
                <span>Email</span>
              </a>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* =====================================================================
          10. FOOTER
         ===================================================================== */}
      <footer className="bg-[#061530] text-white pt-10 pb-6 border-t border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-8 pb-8 border-b border-white/10">
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center gap-3">
              <SafeImage
                src={IMAGES.logo}
                alt="ERI Logo"
                className="w-11 h-11 rounded-lg object-contain bg-[#F7F6F2] p-0.5 shrink-0"
                fallbackText="ERI"
              />
              <div>
                <p className="font-display text-base font-bold">Education Revolution Institute</p>
                <p className="text-xs italic text-[#FACC15]">Shape Your Future Today</p>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Trusted smart-classroom and digital learning institute serving Classes 4–12 in Darbhanga &amp; Online
              Global batches since 2020.
            </p>
          </div>

          <div className="lg:col-span-2 space-y-2 text-xs">
            <p className="font-label font-bold text-white uppercase tracking-wider text-[11px]">Quick Links</p>
            <ul className="space-y-1.5 text-slate-300">
              <li>
                <button type="button" onClick={() => scrollTo('top')} className="hover:text-[#FACC15] cursor-pointer">
                  Home
                </button>
              </li>
              <li>
                <button type="button" onClick={() => scrollTo('why-eri')} className="hover:text-[#FACC15] cursor-pointer">
                  About Us
                </button>
              </li>
              <li>
                <button type="button" onClick={() => scrollTo('courses')} className="hover:text-[#FACC15] cursor-pointer">
                  Courses
                </button>
              </li>
              <li>
                <button type="button" onClick={() => scrollTo('enquiry')} className="hover:text-[#FACC15] cursor-pointer">
                  Contact
                </button>
              </li>
            </ul>
          </div>

          <div className="lg:col-span-2 space-y-2 text-xs">
            <p className="font-label font-bold text-white uppercase tracking-wider text-[11px]">Our Courses</p>
            <ul className="space-y-1.5 text-slate-300">
              {siteData.courses.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setActiveCourseModal(c)}
                    className="hover:text-[#FACC15] text-left cursor-pointer"
                  >
                    {c.tag} • {c.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-2 space-y-2 text-xs">
            <p className="font-label font-bold text-white uppercase tracking-wider text-[11px]">Our Branches</p>
            <ul className="space-y-2 text-slate-300">
              {siteData.branches.map((b) => (
                <li key={b.id}>
                  <a
                    href={b.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-[#FACC15] inline-flex items-start gap-1"
                  >
                    <span className="material-symbols-outlined text-sm text-[#FACC15] shrink-0">location_on</span>
                    <span>{b.shortName}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-2 space-y-2 text-xs">
            <p className="font-label font-bold text-white uppercase tracking-wider text-[11px]">Contact Us</p>
            <div className="space-y-1.5 text-slate-300">
              <a
                href={`tel:${siteData.contact.phonePrimary.replace(/[^\d+]/g, '')}`}
                className="flex items-center gap-1.5 hover:text-[#FACC15]"
              >
                <span className="material-symbols-outlined text-sm text-[#FACC15]">call</span>
                <span>{siteData.contact.phonePrimary}</span>
              </a>
              <a href={`mailto:${siteData.contact.email}`} className="flex items-center gap-1.5 hover:text-[#FACC15] break-all">
                <span className="material-symbols-outlined text-sm text-[#FACC15]">mail</span>
                <span>{siteData.contact.email}</span>
              </a>
            </div>
            {configuredSocials.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {configuredSocials.map((s) => (
                  <a
                    key={s.label}
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/20 text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <span className="material-symbols-outlined text-sm">{s.icon}</span>
                    <span>{s.label}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-slate-400">
          <p>© 2020–2026 Education Revolution Institute. All Rights Reserved.</p>
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => setLegalModal('privacy')} className="hover:text-white cursor-pointer">
              Privacy Policy
            </button>
            <span>|</span>
            <button type="button" onClick={() => setLegalModal('terms')} className="hover:text-white cursor-pointer">
              Terms &amp; Conditions
            </button>
          </div>
        </div>
      </footer>

      {/* =====================================================================
          INTERACTIVE MODALS (POSTER, COURSE, ALL COURSES, TEACHERS, VIDEOS, GATE, LEGAL)
         ===================================================================== */}

      {/* Poster Preview Modal */}
      {activePosterModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-lg w-full rounded-2xl bg-white text-[#0A1F44] overflow-hidden shadow-2xl">
            <div className="relative h-64 bg-[#071630]">
              <SafeImage
                src={activePosterModal.imageUrl || IMAGES.respirationPoster}
                alt={activePosterModal.title}
                className="w-full h-full object-contain"
                fallbackText="ERI Poster"
              />
              <button
                type="button"
                onClick={() => setActivePosterModal(null)}
                className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-5 space-y-3">
              <span className="inline-block px-2.5 py-0.5 rounded bg-amber-100 text-amber-900 font-label text-xs font-bold">
                {activePosterModal.badge}
              </span>
              <h3 className="font-display text-xl font-extrabold">{activePosterModal.title}</h3>
              <p className="text-xs text-slate-600 leading-relaxed">{activePosterModal.subtitle}</p>
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handlePosterCta(activePosterModal)}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#0A1F44] text-white font-label text-xs font-bold cursor-pointer"
                >
                  {activePosterModal.ctaLabel} →
                </button>
                <button
                  type="button"
                  onClick={() => setActivePosterModal(null)}
                  className="px-4 min-h-[42px] rounded-xl border border-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Course Detail Modal */}
      {activeCourseModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-xl w-full rounded-2xl bg-white text-[#0A1F44] overflow-hidden shadow-2xl">
            <div className="relative h-48 bg-[#071630]">
              <SafeImage
                src={activeCourseModal.imageUrl || IMAGES.smartBoardHeart}
                alt={activeCourseModal.title}
                className="w-full h-full object-cover"
                fallbackText={activeCourseModal.title}
              />
              <button
                type="button"
                onClick={() => setActiveCourseModal(null)}
                className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="px-3 py-1 rounded-lg bg-blue-100 text-blue-900 font-label text-xs font-bold">
                  {activeCourseModal.tag}
                </span>
                <span className="font-mono text-xs text-slate-600">{activeCourseModal.boards}</span>
              </div>
              <h3 className="font-display text-2xl font-extrabold">{activeCourseModal.title}</h3>
              <p className="text-xs text-slate-700 leading-relaxed">{activeCourseModal.overview}</p>
              <div className="space-y-1.5">
                <p className="font-label text-xs font-bold text-[#0A1F44]">Key Focus Areas:</p>
                <ul className="space-y-1 text-xs text-slate-700">
                  {(Array.isArray(activeCourseModal.highlights) ? activeCourseModal.highlights : []).map((h) => (
                    <li key={h} className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm text-emerald-600">check_circle</span>
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
                <p>
                  <strong>Schedule &amp; Mode:</strong> {activeCourseModal.scheduleNote}
                </p>
                <p>
                  <strong>Fee Info:</strong> {activeCourseModal.feeSummary}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setEnquiryClass(`${activeCourseModal.tag} ${activeCourseModal.title}`);
                    setActiveCourseModal(null);
                    scrollTo('enquiry');
                  }}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold cursor-pointer"
                >
                  Enquire for This Course →
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveCourseModal(null);
                    openLogin('register');
                  }}
                  className="px-4 min-h-[42px] rounded-xl bg-[#0A1F44] text-white font-label text-xs font-bold cursor-pointer"
                >
                  Register Online
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* All Courses Modal */}
      {allCoursesOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-3xl w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 max-h-[85vh] overflow-y-auto shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-display text-xl font-extrabold">All Courses at Education Revolution Institute</h3>
                <p className="text-xs text-slate-600">Sobhan Branch • Allalpatti Branch • Online Global Batches</p>
              </div>
              <button
                type="button"
                onClick={() => setAllCoursesOpen(false)}
                className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {siteData.courses.map((c) => (
                <div key={c.id} className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="px-2.5 py-0.5 rounded bg-blue-100 text-blue-900 text-xs font-bold">{c.tag}</span>
                    <span className="text-[11px] font-mono text-slate-500">{c.boards}</span>
                  </div>
                  <h4 className="font-title text-base font-extrabold">{c.title}</h4>
                  <p className="text-xs text-slate-600">{c.overview}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setAllCoursesOpen(false);
                      setActiveCourseModal(c);
                    }}
                    className="w-full min-h-[38px] rounded-lg bg-[#0A1F44] text-white text-xs font-bold cursor-pointer"
                  >
                    View Syllabus &amp; Enquire →
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Teachers Directory Modal */}
      {teachersModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-3xl w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 max-h-[85vh] overflow-y-auto shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-display text-xl font-extrabold">Our Dedicated Educators</h3>
                <p className="text-xs text-slate-600">Authentic ERI Darbhanga Faculty Profiles</p>
              </div>
              <button
                type="button"
                onClick={() => setTeachersModalOpen(false)}
                className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {siteData.teachers.map((t) => (
                <div key={t.id} className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50">
                  <div className="flex items-center gap-3">
                    <SafeImage
                      src={t.photoUrl || IMAGES.chandSir}
                      alt={t.name}
                      className="w-16 h-16 rounded-full object-cover object-top border border-slate-300 shrink-0"
                      fallbackText={t.name.slice(0, 2)}
                    />
                    <div>
                      <h4 className="font-title text-base font-extrabold">{t.name}</h4>
                      <p className="text-xs font-semibold text-blue-700">{t.role}</p>
                      <p className="text-[11px] text-slate-500">{t.subjects}</p>
                    </div>
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{t.bio}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setTeachersModalOpen(false);
                      setActiveTeacherIntro(t);
                    }}
                    className="w-full min-h-[38px] rounded-lg bg-[#0A1F44] text-white text-xs font-bold cursor-pointer"
                  >
                    View Teaching Approach →
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Teacher Intro Modal */}
      {activeTeacherIntro && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-lg w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-extrabold">Faculty Introduction</h3>
              <button
                type="button"
                onClick={() => setActiveTeacherIntro(null)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            <div className="flex items-center gap-4">
              <SafeImage
                src={activeTeacherIntro.photoUrl || IMAGES.chandSir}
                alt={activeTeacherIntro.name}
                className="w-20 h-20 rounded-2xl object-cover object-top border border-slate-300 shrink-0"
                fallbackText={activeTeacherIntro.name.slice(0, 2)}
              />
              <div>
                <h4 className="font-title text-lg font-extrabold">{activeTeacherIntro.name}</h4>
                <p className="text-xs font-bold text-blue-700">{activeTeacherIntro.role}</p>
                <p className="text-xs text-slate-600 mt-0.5">{activeTeacherIntro.subjects}</p>
              </div>
            </div>
            <p className="text-xs text-slate-700 leading-relaxed">{activeTeacherIntro.bio}</p>
            <div className="rounded-xl bg-blue-50 border border-blue-100 p-3.5 text-xs text-blue-950">
              <p className="font-bold mb-1">Classroom Method</p>
              <p>{activeTeacherIntro.introNotes || activeTeacherIntro.bio}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTeacherIntro(null);
                  scrollTo('enquiry');
                }}
                className="flex-1 min-h-[40px] rounded-xl bg-[#FACC15] text-[#0A1F44] text-xs font-bold cursor-pointer"
              >
                Enquire About Batch →
              </button>
              <button
                type="button"
                onClick={() => setActiveTeacherIntro(null)}
                className="px-4 min-h-[40px] rounded-xl border border-slate-300 text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Classroom Photos & Videos Modal */}
      {videosModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-4xl w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-5 max-h-[88vh] overflow-y-auto shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-display text-xl font-extrabold">
                  Inside ERI Smart Classrooms &amp; Video Previews
                </h3>
                <p className="text-xs text-slate-600">
                  Real Darbhanga classroom photographs &amp; topic previews • Full video archive available after login
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVideosModalOpen(false)}
                className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {siteData.videos.map((v) => (
                <div key={v.id} className="rounded-xl border border-slate-200 overflow-hidden flex flex-col justify-between">
                  <div>
                    <div className="relative h-40 bg-[#071630]">
                      <SafeImage
                        src={v.thumbnailUrl || IMAGES.smartBoardHeart}
                        alt={v.title}
                        className="w-full h-full object-cover"
                        fallbackText={v.subject}
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white font-mono text-[10px]">
                        {v.duration}
                      </span>
                    </div>
                    <div className="p-3.5 space-y-1.5">
                      <span className="text-[10px] font-bold text-blue-700 uppercase">
                        {v.subject} • {v.classLevel}
                      </span>
                      <h4 className="font-title text-sm font-bold leading-snug">{v.title}</h4>
                      <p className="text-[11px] text-slate-600 line-clamp-2">{v.description}</p>
                    </div>
                  </div>
                  <div className="p-3.5 pt-0">
                    <button
                      type="button"
                      onClick={() => {
                        setVideosModalOpen(false);
                        setActiveVideoPreview(v);
                      }}
                      className="w-full min-h-[38px] rounded-lg bg-[#0A1F44] text-white text-xs font-bold cursor-pointer"
                    >
                      Open Lesson Preview →
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="text-xs text-blue-950">
                <p className="font-bold">Want full access to all recorded CBSE &amp; IGCSE Video Lectures?</p>
                <p className="text-blue-800">Sign in or register as a student to unlock the full Video Lecture Library.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setVideosModalOpen(false);
                  handleProtectedResource('videos', 'Video Lectures');
                }}
                className="px-4 min-h-[40px] rounded-xl bg-[#0A1F44] text-white text-xs font-bold shrink-0 cursor-pointer"
              >
                Go to Full Video Library →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Individual Video / Class Preview Modal */}
      {activeVideoPreview && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-2xl w-full rounded-2xl bg-[#0A1F44] text-white overflow-hidden shadow-2xl border border-white/15">
            <div className="relative h-64 sm:h-72 bg-black">
              <SafeImage
                src={activeVideoPreview.thumbnailUrl || IMAGES.smartBoardHeart}
                alt={activeVideoPreview.title}
                className="w-full h-full object-contain"
                fallbackText={activeVideoPreview.title}
              />
              <button
                type="button"
                onClick={() => setActiveVideoPreview(null)}
                className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/70 text-white flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
              <span className="absolute bottom-3 left-3 px-3 py-1 rounded-full bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold">
                {activeVideoPreview.teacherName} • {activeVideoPreview.duration}
              </span>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <p className="text-xs font-mono text-[#FACC15]">
                  {activeVideoPreview.subject} • {activeVideoPreview.classLevel}
                </p>
                <h3 className="font-display text-xl font-bold mt-1">{activeVideoPreview.title}</h3>
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">{activeVideoPreview.description}</p>
              {Array.isArray(activeVideoPreview.keyTopics) && activeVideoPreview.keyTopics.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {activeVideoPreview.keyTopics.map((topic) => (
                    <span key={topic} className="px-2.5 py-1 rounded-md bg-white/10 text-[11px] font-medium">
                      ✓ {topic}
                    </span>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveVideoPreview(null);
                    handleProtectedResource('videos', 'Video Lectures');
                  }}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold cursor-pointer"
                >
                  Open Full Lecture in Portal →
                </button>
                <button
                  type="button"
                  onClick={() => setActiveVideoPreview(null)}
                  className="px-4 min-h-[42px] rounded-xl border border-white/25 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Branches Directory Modal */}
      {branchesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-2xl w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-xl font-extrabold">ERI Darbhanga Branch Directory</h3>
              <button
                type="button"
                onClick={() => setBranchesModalOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="space-y-3">
              {siteData.branches.map((b) => (
                <div key={b.id} className="rounded-xl border border-slate-200 p-4 space-y-2 bg-slate-50">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-title text-base font-extrabold">{b.name}</h4>
                    {b.ratingLabel && <span className="text-xs font-bold text-amber-700">{b.ratingLabel}</span>}
                  </div>
                  <p className="text-xs text-slate-700">{b.address}</p>
                  <p className="text-xs font-mono text-slate-600">{b.timings}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <a
                      href={b.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 min-h-[36px] rounded-lg bg-[#0A1F44] text-white text-xs font-semibold inline-flex items-center gap-1"
                    >
                      View on Google Maps
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyAddress(b.address, b.name)}
                      className="px-3 min-h-[36px] rounded-lg border border-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      Copy Address
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Protected Digital Learning Registration / Sign-In Gate Modal */}
      {gateModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-2xl bg-blue-100 text-[#0A1F44] mx-auto flex items-center justify-center">
              <span className="material-symbols-outlined text-2xl">lock_open</span>
            </div>
            <h3 className="font-display text-xl font-extrabold">Student Access Required</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in with your ERI account or complete quick registration to unlock{' '}
              <strong>{gateModal.label}</strong>. After authentication, you will be redirected directly to{' '}
              <strong>{gateModal.label}</strong>.
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const target = gateModal.targetRoute;
                  setGateModal(null);
                  openLogin('signin', target);
                }}
                className="w-full min-h-[44px] rounded-xl bg-[#0A1F44] text-white font-label text-xs font-bold hover:bg-[#13336D] cursor-pointer"
              >
                Sign In to Open {gateModal.label} →
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = gateModal.targetRoute;
                  setGateModal(null);
                  openLogin('register', target);
                }}
                className="w-full min-h-[44px] rounded-xl bg-[#FACC15] text-[#0A1F44] font-label text-xs font-bold hover:bg-[#F59E0B] cursor-pointer"
              >
                Register as New Student →
              </button>
              <button
                type="button"
                onClick={() => {
                  setGateModal(null);
                  handleStartSampleQuiz();
                  scrollTo('sample-test');
                }}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Try Free Sample Test First
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Privacy Policy & Terms Modal */}
      {legalModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-lg w-full rounded-2xl bg-white text-[#0A1F44] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-lg font-extrabold">
                {legalModal === 'privacy' ? 'Privacy Policy — ERI' : 'Terms & Conditions — ERI'}
              </h3>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="text-xs text-slate-700 space-y-2 leading-relaxed">
              {legalModal === 'privacy' ? (
                <>
                  <p>
                    Education Revolution Institute collects student name, guardian details, mobile number, and academic
                    preferences solely for admission counselling, OTP authentication, batch assignment, and academic
                    progress tracking across our Sobhan, Allalpatti, and Online Global branches.
                  </p>
                  <p>
                    Student accounts are protected with encrypted passwords, mobile/email verification, and strict
                    role-based access control. For privacy requests, contact {siteData.contact.email}.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    Digital learning modules, study notes, video lectures, and CBT online exams on this portal are
                    intended strictly for enrolled and registered Education Revolution Institute scholars.
                  </p>
                  <p>
                    Unauthorized redistribution of institute study material or bypassing proctored test rules may result
                    in account suspension by ERI administration.
                  </p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLegalModal(null)}
              className="w-full min-h-[40px] rounded-xl bg-[#0A1F44] text-white text-xs font-bold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
