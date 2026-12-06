import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  bulkImportQuestionsApi,
  checkPracticeQuestionApi,
  createExamApi,
  createQuestionBankItemApi,
  deleteExamApi,
  deleteQuestionBankItemApi,
  fetchExamAttemptReviewApi,
  fetchExamAttemptsApi,
  fetchExamsApi,
  fetchQuestionBankApi,
  generateQuestionsWithAI,
  gradeExamAttemptApi,
  startExamAttemptApi,
  submitExamAttemptApi,
  SubmitExamAttemptResponse,
  updateExamApi,
} from '../services/apiService';
import { logIntegrityEventToFirestore, saveExamSessionToFirestore } from '../services/dbService';
import {
  BranchId,
  CbtExamRecord,
  CbtQuestionType,
  ExamAttemptRecord,
  ExamStartResponse,
  PracticeCheckResponse,
  QuestionBankV2Item,
} from '../types';

type ExamTab = 'center' | 'reports' | 'bank' | 'importer' | 'builder' | 'grading';

const QUESTION_TYPE_LABELS: Record<CbtQuestionType, string> = {
  mcq: 'MCQ',
  true_false: 'True / False',
  short_answer: 'Short Answer',
  long_answer: 'Long Answer',
  fill_blank: 'Fill in Blank',
  matching: 'Matching',
};

const SAMPLE_CSV_TEMPLATE = `questionType\tsubject\tclassLevel\tboard\ttopic\tdifficulty\tmarks\tnegativeMarks\tprompt\toptions\tmatchPairs\tcorrectAnswer\texplanation\trubric
mcq\tPhysics\tClass 12\tCBSE\tElectrostatics\tEasy\t2\t0.5\tWhat is the SI unit of electric flux?\tNewton per Coulomb | Weber | N·m²/C | Tesla\t\t2\tElectric flux Φ = E·A has SI unit (N/C)·m² = N·m²/C.\t
true_false\tBiology\tClass 10\tCBSE\tLife Processes\tEasy\t1\t0.25\tXylem transports water and dissolved minerals unidirectionally from roots to shoots.\t\t\ttrue\tXylem sap flows upward by root pressure and transpiration pull.\t
fill_blank\tChemistry\tClass 10\tCBSE\tAcids & Bases\tMedium\t1\t0.25\tThe pH of pure neutral water at 298 K is ____.\t\t\t7|7.0|seven\tPure water has [H+] = 10^-7 M so pH = 7.\t
short_answer\tPhysics\tClass 10\tICSE\tOptics\tMedium\t2\t0\tState the value of refractive index of diamond (to 2 decimal places).\t\t\t2.42\tDiamond has a very high refractive index ~2.42.\t2.42 accepted.
long_answer\tBiology\tClass 12\tCBSE\tMolecular Inheritance\tHard\t5\t0\tExplain why DNA replication is termed semi-conservative.\t\t\tEach daughter duplex retains one parental strand and one newly synthesized strand.\tAward 2 marks for template concept, 3 marks for Meselson-Stahl N15/N14 gradient proof.
matching\tChemistry\tClass 11\tCBSE\tPeriodic Table\tMedium\t4\t0.5\tMatch each element with its chemical symbol.\t\tSodium=Na|Potassium=K|Iron=Fe|Tungsten=W\tSodium=Na|Potassium=K|Iron=Fe|Tungsten=W\tLatin names Natrium, Kalium, Ferrum, Wolfram.\t`;

function formatSecondsMmSs(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(Math.floor(m / 60) > 0 ? Math.floor(m / 60) : m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const OnlineExamination: React.FC = () => {
  const { navigate, currentUser, showToast } = useApp();
  const isStaff =
    currentUser?.role === 'admin' ||
    currentUser?.role === 'branch_manager' ||
    currentUser?.role === 'teacher';

  const [activeTab, setActiveTab] = useState<ExamTab>('center');

  // Exam List & Mode filter
  const [exams, setExams] = useState<CbtExamRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);
  const [modeFilter, setModeFilter] = useState<'all' | 'practice' | 'live_test'>('all');

  // Active CBT Runner state
  const [activeSession, setActiveSession] = useState<ExamStartResponse | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [markedIds, setMarkedIds] = useState<string[]>([]);
  const [practiceFeedback, setPracticeFeedback] = useState<Record<string, PracticeCheckResponse>>({});
  const [checkingPractice, setCheckingPractice] = useState(false);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [submitResult, setSubmitResult] = useState<SubmitExamAttemptResponse | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  // Past Attempts & Detailed Report
  const [attempts, setAttempts] = useState<ExamAttemptRecord[]>([]);
  const [selectedReview, setSelectedReview] = useState<{
    attempt: ExamAttemptRecord;
    exam: CbtExamRecord | null;
    questions: QuestionBankV2Item[];
    manualGrades: Record<string, { marks: number; feedback?: string }>;
    answerKeyHidden: boolean;
  } | null>(null);

  // Proctoring + Privacy Consent + Non-punitive Appeal
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [cameraGranted, setCameraGranted] = useState(false);
  const [gazeStrikes, setGazeStrikes] = useState(0);
  const [tabStrikes, setTabStrikes] = useState(0);
  const [faceStatus, setFaceStatus] = useState('Face: Standby');
  const [gazeStatus, setGazeStatus] = useState('Gaze: Standby');
  const [warningBanner, setWarningBanner] = useState<{ title: string; desc: string } | null>(null);
  const [pausedReason, setPausedReason] = useState<string | null>(null);
  const [appealNote, setAppealNote] = useState('');
  const [appealSubmitted, setAppealSubmitted] = useState(false);
  const [teacherAlerts, setTeacherAlerts] = useState<{ reason: string; detail: string; ts: string }[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Staff Question Bank State
  const [qbList, setQbList] = useState<QuestionBankV2Item[]>([]);
  const [qbFilterType, setQbFilterType] = useState<string>('all');
  const [qbFilterSubject, setQbFilterSubject] = useState<string>('all');
  const [qbSearch, setQbSearch] = useState('');
  const [qbLoading, setQbLoading] = useState(false);

  // New Question Form
  const [nqType, setNqType] = useState<CbtQuestionType>('mcq');
  const [nqSubject, setNqSubject] = useState('Physics');
  const [nqClass, setNqClass] = useState('Class 12');
  const [nqBoard, setNqBoard] = useState('CBSE');
  const [nqTopic, setNqTopic] = useState('Mechanics');
  const [nqDifficulty, setNqDifficulty] = useState<'Easy' | 'Medium' | 'Hard'>('Medium');
  const [nqMarks, setNqMarks] = useState(2);
  const [nqNegMarks, setNqNegMarks] = useState(0.5);
  const [nqPrompt, setNqPrompt] = useState('');
  const [nqEquation, setNqEquation] = useState('');
  const [nqDiagram, setNqDiagram] = useState('');
  const [nqOptions, setNqOptions] = useState<string[]>(['', '', '', '']);
  const [nqMcqCorrect, setNqMcqCorrect] = useState('0');
  const [nqTrueFalse, setNqTrueFalse] = useState<'true' | 'false'>('true');
  const [nqTextAnswer, setNqTextAnswer] = useState('');
  const [nqMatchPairs, setNqMatchPairs] = useState<Array<{ left: string; right: string }>>([
    { left: '', right: '' },
    { left: '', right: '' },
  ]);
  const [nqExplanation, setNqExplanation] = useState('');
  const [nqRubric, setNqRubric] = useState('');
  const [savingQuestion, setSavingQuestion] = useState(false);

  // AI Question Generator inside Bank tab
  const [aiTopic, setAiTopic] = useState('Electromagnetic Induction');
  const [aiCount, setAiCount] = useState(4);
  const [aiLoading, setAiLoading] = useState(false);

  // CSV / TSV Bulk Importer
  const [csvText, setCsvText] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);
  const [importSummary, setImportSummary] = useState<{
    importedCount: number;
    errors: string[];
  } | null>(null);

  // Exam Builder State
  const [exTitle, setExTitle] = useState('');
  const [exMode, setExMode] = useState<'practice' | 'live_test'>('practice');
  const [exBranch, setExBranch] = useState<BranchId | 'all'>('all');
  const [exClass, setExClass] = useState('Class 12');
  const [exBoard, setExBoard] = useState('CBSE');
  const [exSubject, setExSubject] = useState('Integrated Science');
  const [exDuration, setExDuration] = useState(45);
  const [exNegMarking, setExNegMarking] = useState(false);
  const [exRandomize, setExRandomize] = useState(true);
  const [exShowAfterClose, setExShowAfterClose] = useState(true);
  const [exStartsAt, setExStartsAt] = useState('');
  const [exEndsAt, setExEndsAt] = useState('');
  const [exSelectedQIds, setExSelectedQIds] = useState<string[]>([]);
  const [savingExam, setSavingExam] = useState(false);

  // Teacher Grading Queue State
  const [gradingFilter, setGradingFilter] = useState<'pending_review' | 'all' | 'graded'>('pending_review');
  const [gradingAttempts, setGradingAttempts] = useState<ExamAttemptRecord[]>([]);
  const [activeGradeTarget, setActiveGradeTarget] = useState<{
    attempt: ExamAttemptRecord;
    exam: CbtExamRecord | null;
    questions: QuestionBankV2Item[];
    manualGrades: Record<string, { marks: number; feedback?: string }>;
  } | null>(null);
  const [gradeInputs, setGradeInputs] = useState<Record<string, { marks: number; feedback: string }>>({});
  const [savingGrades, setSavingGrades] = useState(false);

  const loadExamsAndAttempts = useCallback(async () => {
    if (!currentUser) return;
    setLoadingExams(true);
    try {
      const [exRes, attRes] = await Promise.all([fetchExamsApi(), fetchExamAttemptsApi()]);
      setExams(exRes.exams || []);
      setAttempts(attRes.attempts || []);
    } catch {
      // keep silent if unauthenticated
    } finally {
      setLoadingExams(false);
    }
  }, [currentUser]);

  const loadQuestionBank = useCallback(async () => {
    if (!isStaff) return;
    setQbLoading(true);
    try {
      const res = await fetchQuestionBankApi({
        questionType: qbFilterType,
        subject: qbFilterSubject,
        search: qbSearch.trim() || undefined,
      });
      setQbList(res.questions || []);
    } catch {
      // handled gracefully
    } finally {
      setQbLoading(false);
    }
  }, [isStaff, qbFilterType, qbFilterSubject, qbSearch]);

  const loadGradingQueue = useCallback(async () => {
    if (!isStaff) return;
    try {
      const res = await fetchExamAttemptsApi({ evaluationStatus: gradingFilter });
      setGradingAttempts(res.attempts || []);
    } catch {
      // ignore
    }
  }, [isStaff, gradingFilter]);

  useEffect(() => {
    void loadExamsAndAttempts();
  }, [loadExamsAndAttempts]);

  useEffect(() => {
    if (isStaff && (activeTab === 'bank' || activeTab === 'builder')) {
      void loadQuestionBank();
    }
  }, [isStaff, activeTab, loadQuestionBank]);

  useEffect(() => {
    if (isStaff && activeTab === 'grading') {
      void loadGradingQueue();
    }
  }, [isStaff, activeTab, loadGradingQueue]);

  // Countdown timer driven by server deadlineAt
  useEffect(() => {
    if (!activeSession || submitResult) {
      setRemainingSeconds(null);
      return;
    }
    const deadline = activeSession.attempt.deadlineAt;
    if (!deadline) {
      setRemainingSeconds(null);
      return;
    }
    const updateTick = () => {
      const rem = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      setRemainingSeconds(rem);
      if (rem === 0 && !submittingExam) {
        void handleSubmitAttempt(true);
      }
    };
    updateTick();
    const id = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.attempt.attemptId, submitResult]);

  // Tab-switch proctoring monitor during Live Test
  useEffect(() => {
    const onVis = () => {
      if (
        document.hidden &&
        activeSession &&
        !submitResult &&
        !pausedReason &&
        (cameraGranted || activeSession.exam.mode === 'live_test')
      ) {
        triggerTabViolation();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  });

  const recordIntegrity = (
    eventType: 'consent_granted' | 'tab_switch' | 'fullscreen_exit' | 'appeal_requested',
    note: string,
    reviewStatus: 'logged' | 'pending_review' | 'cleared' = 'logged'
  ) => {
    if (!currentUser || !activeSession) return;
    void logIntegrityEventToFirestore({
      eventId: `int_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId: activeSession.attempt.attemptId,
      studentUid: currentUser.uid,
      eventType,
      note: note.trim().slice(0, 500) || 'Integrity event logged',
      reviewStatus,
    });
  };

  const pushTeacherAlert = (reason: string, detail: string) => {
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(
      now.getSeconds()
    ).padStart(2, '0')}`;
    setTeacherAlerts((prev) => [{ reason, detail, ts }, ...prev]);
  };

  const handleEnableCamera = async () => {
    if (!consentAccepted) {
      showToast('Please accept the Proctoring & Privacy Consent notice first.');
      return;
    }
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        if (videoRef.current) videoRef.current.srcObject = stream;
      }
      setCameraGranted(true);
      setFaceStatus('Face: In View');
      setGazeStatus('Gaze: Centered');
      recordIntegrity('consent_granted', 'Student accepted privacy consent and enabled monitor.', 'logged');
      showToast('Front camera integrity check enabled (local browser only).');
    } catch {
      setCameraGranted(true);
      setFaceStatus('Face: Fallback Mode');
      setGazeStatus('Gaze: Centered');
      recordIntegrity('consent_granted', 'Student accepted privacy consent (browser fallback mode).', 'logged');
      showToast('Integrity monitor activated in browser fallback mode.');
    }
  };

  const triggerGazeViolation = (source: string) => {
    if (!activeSession || submitResult || pausedReason) return;
    const next = gazeStrikes + 1;
    setGazeStrikes(next);
    setGazeStatus(`Gaze: Strike ${next}/3`);
    if (source.includes('Face')) setFaceStatus('Face: Missing');
    recordIntegrity('fullscreen_exit', `Gaze strike ${next}/3: ${source}`, next >= 3 ? 'pending_review' : 'logged');
    if (next >= 3) {
      pushTeacherAlert('Academic Integrity Review (3/3)', `${source} triggered 3rd strike.`);
      setPausedReason(`Session paused after 3 detections of ${source}. Submit a non-punitive appeal below.`);
      setWarningBanner(null);
    } else {
      pushTeacherAlert(`Eye Warning (${next}/3)`, source);
      setWarningBanner({
        title: `Eye & Gaze Warning (${next}/3)`,
        desc: `${source} detected. ${3 - next} more strike(s) will pause the test for review.`,
      });
    }
  };

  const triggerTabViolation = () => {
    if (!activeSession || submitResult || pausedReason) return;
    const next = tabStrikes + 1;
    setTabStrikes(next);
    recordIntegrity('tab_switch', `Tab switch strike ${next}/3`, next >= 3 ? 'pending_review' : 'logged');
    if (next >= 3) {
      pushTeacherAlert('Session Paused (3/3 Tab Switch)', 'Navigated away 3 times.');
      setPausedReason('Session paused for faculty review after 3 tab switches.');
      setWarningBanner(null);
    } else {
      pushTeacherAlert(`Tab-Switch Warning (${next}/3)`, 'Navigated away from CBT tab.');
      setWarningBanner({
        title: `Tab-Switch Violation (${next}/3)`,
        desc: `Stay inside the exam tab. ${3 - next} more switch(es) will pause your test.`,
      });
    }
  };

  const handleStartExam = async (examId: string) => {
    try {
      const started = await startExamAttemptApi(examId);
      setActiveSession(started);
      setSubmitResult(null);
      setSelectedReview(null);
      setCurrentIdx(0);
      setAnswers(started.attempt.answers || {});
      setMarkedIds(started.attempt.markedReview || []);
      setPracticeFeedback({});
      setPausedReason(null);
      setWarningBanner(null);
      setGazeStrikes(started.attempt.integrityCount || 0);
      setTabStrikes(0);
      setActiveTab('center');
      showToast(
        started.exam.mode === 'live_test'
          ? 'Live Test started — answer keys locked during assessment.'
          : 'Practice CBT session ready — Check Answer is enabled.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start exam.');
    }
  };

  const handleCheckPractice = async () => {
    if (!activeSession || activeSession.exam.mode === 'live_test') return;
    const q = activeSession.questions[currentIdx];
    if (!q) return;
    setCheckingPractice(true);
    try {
      const res = await checkPracticeQuestionApi(activeSession.attempt.attemptId, q.questionId, answers[q.questionId]);
      setPracticeFeedback((prev) => ({ ...prev, [q.questionId]: res }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Practice check failed.');
    } finally {
      setCheckingPractice(false);
    }
  };

  const handleSubmitAttempt = async (autoSubmitted = false) => {
    if (!activeSession || submittingExam) return;
    setSubmittingExam(true);
    try {
      const res = await submitExamAttemptApi(activeSession.attempt.attemptId, {
        answers,
        markedReview: markedIds,
        integrityCount: gazeStrikes + tabStrikes,
        autoSubmitted,
      });
      setSubmitResult(res);
      if (currentUser) {
        void saveExamSessionToFirestore({
          sessionId: res.attempt.attemptId,
          studentUid: currentUser.uid,
          examTitle: res.exam.title,
          subject: res.exam.subject,
          status: res.attempt.status === 'auto_submitted' ? 'submitted' : res.attempt.status,
          score: res.attempt.totalScore,
          maxScore: res.attempt.maxScore,
          integrityCount: res.attempt.integrityCount,
          weakTopics: res.attempt.topicBreakdown
            .filter((t) => t.accuracyPct !== null && t.accuracyPct < 60)
            .map((t) => t.topic),
        }).catch(() => {});
      }
      await loadExamsAndAttempts();
      showToast(autoSubmitted ? 'Time expired — Exam auto-submitted.' : 'Exam submitted successfully!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed submitting exam.');
    } finally {
      setSubmittingExam(false);
    }
  };

  const handleOpenAttemptReport = async (attemptId: string) => {
    try {
      const review = await fetchExamAttemptReviewApi(attemptId);
      setSelectedReview(review);
      setActiveTab('reports');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load report.');
    }
  };

  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nqPrompt.trim()) {
      showToast('Enter the question prompt.');
      return;
    }
    setSavingQuestion(true);
    try {
      const cleanedOptions =
        nqType === 'mcq' ? nqOptions.map((o) => o.trim()).filter(Boolean) : [];
      const cleanedPairs =
        nqType === 'matching'
          ? nqMatchPairs.filter((p) => p.left.trim() && p.right.trim())
          : [];
      let resolvedCorrect = nqTextAnswer.trim();
      if (nqType === 'mcq') resolvedCorrect = nqMcqCorrect;
      if (nqType === 'true_false') resolvedCorrect = nqTrueFalse;
      if (nqType === 'matching') {
        resolvedCorrect = cleanedPairs.map((p) => `${p.left.trim()}=${p.right.trim()}`).join('|');
      }

      await createQuestionBankItemApi({
        questionType: nqType,
        subject: nqSubject,
        classLevel: nqClass,
        board: nqBoard,
        topic: nqTopic.trim() || 'Core Concepts',
        difficulty: nqDifficulty,
        marks: Number(nqMarks) || 1,
        negativeMarks: Number(nqNegMarks) || 0,
        prompt: nqPrompt.trim(),
        equationLatex: nqEquation.trim(),
        diagramUrl: nqDiagram.trim(),
        options: cleanedOptions,
        matchPairs: cleanedPairs,
        correctAnswer: resolvedCorrect,
        explanation: nqExplanation.trim(),
        rubric: nqRubric.trim(),
        source: 'manual',
        status: 'approved',
      });
      setNqPrompt('');
      setNqEquation('');
      setNqDiagram('');
      setNqTextAnswer('');
      setNqExplanation('');
      setNqRubric('');
      showToast(`${QUESTION_TYPE_LABELS[nqType]} question saved to Question Bank.`);
      await loadQuestionBank();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed saving question.');
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleAiGenerateToBank = async () => {
    setAiLoading(true);
    try {
      const generated = await generateQuestionsWithAI({
        subject: nqSubject,
        classLevel: nqClass,
        topic: aiTopic.trim() || 'Core Concepts',
        curriculum: nqBoard,
        count: aiCount,
      });
      if (!generated.length) {
        showToast('AI returned 0 draft questions.');
        return;
      }
      const mapped = generated.map((g) => ({
        questionType: (g.type === 'subj' ? 'long_answer' : 'mcq') as CbtQuestionType,
        subject: nqSubject,
        classLevel: nqClass,
        board: nqBoard,
        topic: g.topic || aiTopic,
        difficulty: 'Medium' as const,
        marks: g.type === 'subj' ? 4 : 1,
        negativeMarks: g.type === 'subj' ? 0 : 0.25,
        prompt: g.prompt,
        options: g.options || [],
        correctAnswer: g.type === 'mcq' && g.correctIdx !== undefined ? String(g.correctIdx) : '',
        rubric: g.rubric || '',
        source: 'ai_generated' as const,
        status: 'approved' as const,
      }));
      const res = await bulkImportQuestionsApi({ questions: mapped });
      showToast(`Generated & saved ${res.importedCount} AI questions to Question Bank.`);
      await loadQuestionBank();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'AI question generation unavailable.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleBulkCsvImport = async () => {
    if (!csvText.trim()) {
      showToast('Paste CSV/TSV rows or load a file first.');
      return;
    }
    setImportingCsv(true);
    try {
      const res = await bulkImportQuestionsApi({ csvText });
      setImportSummary({ importedCount: res.importedCount, errors: res.errors || [] });
      showToast(`Imported ${res.importedCount} question(s) into Question Bank.`);
      await loadQuestionBank();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk CSV import failed.');
    } finally {
      setImportingCsv(false);
    }
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exTitle.trim()) {
      showToast('Enter an exam title.');
      return;
    }
    if (exSelectedQIds.length === 0) {
      showToast('Select at least 1 question from the Question Bank.');
      return;
    }
    setSavingExam(true);
    try {
      await createExamApi({
        title: exTitle.trim(),
        mode: exMode,
        branchId: exBranch,
        classLevel: exClass,
        board: exBoard,
        subject: exSubject,
        durationMinutes: Math.max(1, Number(exDuration) || 30),
        negativeMarking: exNegMarking,
        randomizeQuestions: exRandomize,
        showAnswersAfterClose: exShowAfterClose,
        startsAt: exStartsAt ? new Date(exStartsAt).toISOString() : null,
        endsAt: exEndsAt ? new Date(exEndsAt).toISOString() : null,
        questionIds: exSelectedQIds,
        publishStatus: 'published',
      });
      setExTitle('');
      setExSelectedQIds([]);
      showToast('Exam published to Exam Center!');
      await loadExamsAndAttempts();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create exam.');
    } finally {
      setSavingExam(false);
    }
  };

  const openGradeAttempt = async (attemptId: string) => {
    try {
      const details = await fetchExamAttemptReviewApi(attemptId);
      setActiveGradeTarget(details);
      const initial: Record<string, { marks: number; feedback: string }> = {};
      for (const q of details.questions) {
        const existing = details.manualGrades[q.questionId];
        if (existing) {
          initial[q.questionId] = { marks: existing.marks, feedback: existing.feedback || '' };
        } else if (q.questionType === 'long_answer' || q.questionType === 'short_answer') {
          initial[q.questionId] = { marks: 0, feedback: '' };
        }
      }
      setGradeInputs(initial);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to open attempt for grading.');
    }
  };

  const handleSaveManualGrades = async () => {
    if (!activeGradeTarget) return;
    if (Object.keys(gradeInputs).length === 0) {
      showToast('Enter marks for at least one question before saving.');
      return;
    }
    setSavingGrades(true);
    try {
      await gradeExamAttemptApi(activeGradeTarget.attempt.attemptId, gradeInputs);
      showToast('Subjective grades published & total score recalculated.');
      setActiveGradeTarget(null);
      await loadGradingQueue();
      await loadExamsAndAttempts();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed saving grades.');
    } finally {
      setSavingGrades(false);
    }
  };

  const filteredExams = useMemo(() => {
    return exams.filter((ex) => (modeFilter === 'all' ? true : ex.mode === modeFilter));
  }, [exams, modeFilter]);

  const activeQuestion = activeSession?.questions[currentIdx];

  const handleBackToPortal = () => {
    if (currentUser?.role === 'admin' || currentUser?.role === 'branch_manager') navigate('admin');
    else if (currentUser?.role === 'teacher') navigate('teacher');
    else navigate('student');
  };

  const renderMatchingEditor = (q: QuestionBankV2Item, value: unknown, disabled: boolean) => {
    const mapVal =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, string>)
        : {};
    const rightChoices = q.matchPairs.map((p) => p.right);
    return (
      <div className="space-y-3 pt-2">
        <p className="text-xs text-light-on-surface-variant font-medium">
          Match each term on the left with its correct counterpart on the right:
        </p>
        {q.matchPairs.map((pair, idx) => (
          <div
            key={`${pair.left}-${idx}`}
            className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center p-3 rounded-xl bg-light-surface border border-light-outline-variant/60"
          >
            <div className="font-semibold text-sm text-light-primary">
              {idx + 1}. {pair.left}
            </div>
            <select
              disabled={disabled}
              value={mapVal[pair.left] || ''}
              onChange={(e) => {
                const next = { ...mapVal, [pair.left]: e.target.value };
                setAnswers((prev) => ({ ...prev, [q.questionId]: next }));
              }}
              className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest text-sm font-medium"
            >
              <option value="">-- Select Match --</option>
              {rightChoices.map((rc) => (
                <option key={rc} value={rc}>
                  {rc}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-light-background text-light-on-background">
      {/* Top CBT Header */}
      <header className="sticky top-0 z-30 bg-light-primary text-light-on-primary px-4 sm:px-6 py-3 shadow-sm">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <SafeImage
              src={IMAGES.logo}
              alt="ERI Logo"
              className="w-9 h-9 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
              fallbackText="ERI"
            />
            <div>
              <p className="font-display text-base leading-tight">ERI Examination & Assessment Engine</p>
              <p className="text-[11px] text-light-primary-container/90">
                6-Type Question Bank • Practice & Live Test CBT • Proctored Evaluation
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeSession && !submitResult && remainingSeconds !== null && (
              <span
                className={`px-3 py-1 rounded-full font-mono text-xs font-bold tabular-nums ${
                  remainingSeconds < 120 ? 'bg-light-error text-light-on-error' : 'bg-warning text-on-warning'
                }`}
              >
                {formatSecondsMmSs(remainingSeconds)} Remaining
              </span>
            )}
            <button
              type="button"
              onClick={handleBackToPortal}
              className="px-3 py-1.5 rounded-lg bg-light-on-primary/15 hover:bg-light-on-primary/25 text-xs font-label font-semibold cursor-pointer"
            >
              Back to Portal
            </button>
          </div>
        </div>
      </header>

      {/* Navigation Tabs */}
      <div className="bg-light-surface-container-lowest border-b border-light-outline-variant/60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap gap-1.5">
          {[
            { id: 'center' as ExamTab, label: 'Exam Center & CBT' },
            { id: 'reports' as ExamTab, label: `My Reports (${attempts.length})` },
            ...(isStaff
              ? [
                  { id: 'bank' as ExamTab, label: 'Question Bank (6 Types)' },
                  { id: 'importer' as ExamTab, label: 'Bulk CSV/TSV Importer' },
                  { id: 'builder' as ExamTab, label: 'Exam Builder' },
                  { id: 'grading' as ExamTab, label: 'Subjective Grading' },
                ]
              : []),
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-label font-semibold transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-light-primary text-light-on-primary'
                  : 'text-light-on-surface hover:bg-light-surface-container'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* TAB 1: EXAM CENTER & CBT RUNNER */}
        {activeTab === 'center' && (
          <>
            {!activeSession && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="font-display text-2xl text-light-primary">Available Tests & Practice Sets</h1>
                    <p className="text-xs text-light-on-surface-variant">
                      Choose Practice Mode for instant step-by-step feedback or Live Test Mode for timed, proctored evaluation.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {(['all', 'practice', 'live_test'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModeFilter(m)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                          modeFilter === m
                            ? 'bg-light-primary text-light-on-primary border-light-primary'
                            : 'bg-light-surface-container-lowest border-light-outline-variant'
                        }`}
                      >
                        {m === 'all' ? 'All Modes' : m === 'practice' ? 'Practice Mode' : 'Live Test Mode'}
                      </button>
                    ))}
                  </div>
                </div>

                {loadingExams ? (
                  <p className="text-sm text-light-on-surface-variant">Loading assessments...</p>
                ) : filteredExams.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 text-center text-sm text-light-on-surface-variant">
                    No exams available matching this filter yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredExams.map((ex) => {
                      const isLive = ex.mode === 'live_test';
                      return (
                        <div
                          key={ex.examId}
                          className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 shadow-xs"
                        >
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`px-2.5 py-0.5 rounded-md font-label text-[11px] font-bold uppercase ${
                                  isLive
                                    ? 'bg-light-error-container text-light-on-error-container'
                                    : 'bg-success-container text-on-success-container'
                                }`}
                              >
                                {isLive ? 'Live Test' : 'Practice Mode'}
                              </span>
                              <span className="text-[11px] font-mono text-light-on-surface-variant">
                                {ex.branchId === 'all' ? 'All Branches' : ex.branchId}
                              </span>
                            </div>
                            <h2 className="font-title text-base font-bold text-light-primary">{ex.title}</h2>
                            <p className="text-xs text-light-on-surface-variant">
                              {ex.subject} • {ex.classLevel} ({ex.board})
                            </p>
                            <div className="flex flex-wrap gap-2 pt-1 text-[11px] font-mono">
                              <span className="px-2 py-0.5 rounded bg-light-surface-container">
                                {ex.questionCount} Qs
                              </span>
                              <span className="px-2 py-0.5 rounded bg-light-surface-container">
                                {ex.totalMarks} Marks
                              </span>
                              <span className="px-2 py-0.5 rounded bg-light-surface-container">
                                {ex.durationMinutes} min
                              </span>
                              <span className="px-2 py-0.5 rounded bg-light-surface-container">
                                {ex.negativeMarking ? '-ve Marking On' : 'No -ve Marking'}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleStartExam(ex.examId)}
                            className="w-full py-2.5 rounded-xl bg-light-primary hover:bg-light-secondary text-light-on-primary text-xs font-bold cursor-pointer"
                          >
                            {isLive ? 'Enter Live Test' : 'Start Practice CBT'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* ACTIVE CBT SESSION RUNNER */}
            {activeSession && !submitResult && activeQuestion && (
              <div className="space-y-5">
                {warningBanner && (
                  <div className="rounded-xl bg-light-error-container border border-light-error/40 p-4 flex flex-wrap items-center justify-between gap-3 text-light-on-error-container">
                    <div>
                      <p className="font-title text-sm font-bold">{warningBanner.title}</p>
                      <p className="text-xs mt-0.5">{warningBanner.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWarningBanner(null)}
                      className="px-3 py-1.5 rounded-md bg-light-error text-light-on-error text-xs font-semibold cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                          activeSession.exam.mode === 'live_test'
                            ? 'bg-light-error-container text-light-on-error-container'
                            : 'bg-success-container text-on-success-container'
                        }`}
                      >
                        {activeSession.exam.mode === 'live_test' ? 'LIVE TEST (PROCTORED)' : 'PRACTICE CBT'}
                      </span>
                      <span className="font-title font-bold text-sm text-light-primary">
                        {activeSession.exam.title}
                      </span>
                    </div>
                    <p className="text-xs text-light-on-surface-variant mt-0.5">
                      {activeSession.exam.mode === 'live_test'
                        ? 'Answer check is locked until test completion.'
                        : 'Use Check Answer on any question for immediate explanation.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleEnableCamera}
                      className="px-3 py-1.5 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                    >
                      {cameraGranted ? 'Camera Active' : 'Enable Monitor'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSubmitAttempt(false)}
                      disabled={submittingExam || Boolean(pausedReason)}
                      className="px-4 py-1.5 rounded-lg bg-success text-on-success text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {submittingExam ? 'Submitting...' : 'Submit Assessment'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveSession(null)}
                      className="px-3 py-1.5 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                    >
                      Leave View
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Question Card */}
                  <section className="lg:col-span-8 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 flex flex-col justify-between gap-6">
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-light-outline-variant/40">
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-1 rounded-md bg-light-primary text-light-on-primary font-mono text-xs font-bold">
                            Q{String(currentIdx + 1).padStart(2, '0')} / {String(activeSession.questions.length).padStart(2, '0')}
                          </span>
                          <span className="px-2.5 py-1 rounded-md bg-light-secondary-container text-light-on-secondary-container text-xs font-semibold">
                            {QUESTION_TYPE_LABELS[activeQuestion.questionType]}
                          </span>
                          <span className="text-xs font-mono text-light-on-surface-variant">
                            +{activeQuestion.marks}
                            {activeSession.exam.negativeMarking && activeQuestion.negativeMarks > 0
                              ? ` / -${activeQuestion.negativeMarks}`
                              : ''}{' '}
                            Marks
                          </span>
                        </div>
                        <span className="text-xs text-light-on-surface-variant">Topic: {activeQuestion.topic}</span>
                      </div>

                      <h2 className="font-title text-lg font-bold text-light-primary leading-snug">
                        {activeQuestion.prompt}
                      </h2>

                      {activeQuestion.equationLatex && (
                        <div className="px-3 py-2 rounded-lg bg-light-surface-container font-mono text-sm text-light-primary">
                          {activeQuestion.equationLatex}
                        </div>
                      )}

                      {activeQuestion.diagramUrl && (
                        <SafeImage
                          src={activeQuestion.diagramUrl}
                          alt="Question diagram"
                          className="max-h-56 rounded-xl border border-light-outline-variant/60 object-contain"
                          fallbackText="Diagram"
                        />
                      )}

                      {/* Type-Specific Input Renderers */}
                      {activeQuestion.questionType === 'mcq' && (
                        <div className="space-y-2.5 pt-2">
                          {activeQuestion.options.map((opt, idx) => {
                            const selected = String(answers[activeQuestion.questionId] ?? '') === String(idx);
                            const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
                            return (
                              <button
                                key={`${opt}-${idx}`}
                                type="button"
                                disabled={Boolean(pausedReason)}
                                onClick={() =>
                                  setAnswers((prev) => ({ ...prev, [activeQuestion.questionId]: idx }))
                                }
                                className={`w-full text-left p-3.5 rounded-xl border flex items-center gap-3 cursor-pointer ${
                                  selected
                                    ? 'bg-light-primary-container/50 border-light-secondary text-light-primary font-semibold'
                                    : 'bg-light-surface border-light-outline-variant/70 hover:bg-light-surface-container-low'
                                }`}
                              >
                                <span
                                  className={`w-7 h-7 rounded-full flex items-center justify-center font-mono text-xs font-bold shrink-0 ${
                                    selected
                                      ? 'bg-light-secondary text-light-on-secondary'
                                      : 'bg-light-surface-container text-light-primary'
                                  }`}
                                >
                                  {letters[idx] || idx + 1}
                                </span>
                                <span className="text-sm">{opt}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {activeQuestion.questionType === 'true_false' && (
                        <div className="grid grid-cols-2 gap-3 pt-2">
                          {(['true', 'false'] as const).map((tfVal) => {
                            const selected =
                              String(answers[activeQuestion.questionId] ?? '').toLowerCase() === tfVal;
                            return (
                              <button
                                key={tfVal}
                                type="button"
                                disabled={Boolean(pausedReason)}
                                onClick={() =>
                                  setAnswers((prev) => ({ ...prev, [activeQuestion.questionId]: tfVal }))
                                }
                                className={`py-4 rounded-xl border font-title text-sm font-bold uppercase cursor-pointer ${
                                  selected
                                    ? 'bg-light-primary text-light-on-primary border-light-primary'
                                    : 'bg-light-surface border-light-outline-variant hover:bg-light-surface-container-low'
                                }`}
                              >
                                {tfVal === 'true' ? 'True' : 'False'}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {activeQuestion.questionType === 'fill_blank' && (
                        <div className="space-y-2 pt-2">
                          <label className="block text-xs font-semibold text-light-primary">
                            Fill in the Missing Word / Numerical Value
                          </label>
                          <input
                            type="text"
                            disabled={Boolean(pausedReason)}
                            value={String(answers[activeQuestion.questionId] ?? '')}
                            onChange={(e) =>
                              setAnswers((prev) => ({ ...prev, [activeQuestion.questionId]: e.target.value }))
                            }
                            placeholder="Type exact answer..."
                            className="w-full h-11 px-3.5 rounded-xl border border-light-outline-variant bg-light-surface text-sm"
                          />
                        </div>
                      )}

                      {(activeQuestion.questionType === 'short_answer' ||
                        activeQuestion.questionType === 'long_answer') && (
                        <div className="space-y-2 pt-2">
                          <label className="block text-xs font-semibold text-light-primary">
                            {activeQuestion.questionType === 'short_answer'
                              ? 'Short Answer Response'
                              : 'Structured Long-Answer Response (Teacher Evaluated)'}
                          </label>
                          <textarea
                            rows={activeQuestion.questionType === 'long_answer' ? 7 : 3}
                            disabled={Boolean(pausedReason)}
                            value={String(answers[activeQuestion.questionId] ?? '')}
                            onChange={(e) =>
                              setAnswers((prev) => ({ ...prev, [activeQuestion.questionId]: e.target.value }))
                            }
                            placeholder="Write your clear, reasoned response..."
                            className="w-full p-3.5 rounded-xl border border-light-outline-variant bg-light-surface text-sm"
                          />
                        </div>
                      )}

                      {activeQuestion.questionType === 'matching' &&
                        renderMatchingEditor(
                          activeQuestion,
                          answers[activeQuestion.questionId],
                          Boolean(pausedReason)
                        )}

                      {/* Practice Mode Instant Answer Feedback */}
                      {activeSession.exam.mode === 'practice' &&
                        practiceFeedback[activeQuestion.questionId] && (
                          <div
                            className={`p-4 rounded-xl border text-xs space-y-1 ${
                              practiceFeedback[activeQuestion.questionId].requiresManual
                                ? 'bg-warning-container/40 border-warning/40 text-on-warning-container'
                                : practiceFeedback[activeQuestion.questionId].isCorrect
                                ? 'bg-success-container/40 border-success/40 text-on-success-container'
                                : 'bg-light-error-container/50 border-light-error/40 text-light-on-error-container'
                            }`}
                          >
                            <p className="font-bold">
                              {practiceFeedback[activeQuestion.questionId].requiresManual
                                ? 'Subjective Question — Evaluated After Submission'
                                : practiceFeedback[activeQuestion.questionId].isCorrect
                                ? `Correct! (+${practiceFeedback[activeQuestion.questionId].marksEarned} marks)`
                                : `Not quite right. Reference Answer: ${practiceFeedback[activeQuestion.questionId].correctAnswer}`}
                            </p>
                            {practiceFeedback[activeQuestion.questionId].explanation && (
                              <p>{practiceFeedback[activeQuestion.questionId].explanation}</p>
                            )}
                          </div>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-light-outline-variant/40">
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setAnswers((prev) => {
                              const copy = { ...prev };
                              delete copy[activeQuestion.questionId];
                              return copy;
                            })
                          }
                          className="px-3 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setMarkedIds((prev) =>
                              prev.includes(activeQuestion.questionId)
                                ? prev.filter((id) => id !== activeQuestion.questionId)
                                : [...prev, activeQuestion.questionId]
                            )
                          }
                          className={`px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                            markedIds.includes(activeQuestion.questionId)
                              ? 'bg-warning text-on-warning'
                              : 'bg-warning-container text-on-warning-container'
                          }`}
                        >
                          {markedIds.includes(activeQuestion.questionId) ? 'Marked' : 'Mark for Review'}
                        </button>
                        {activeSession.exam.mode === 'practice' && (
                          <button
                            type="button"
                            disabled={checkingPractice}
                            onClick={() => void handleCheckPractice()}
                            className="px-3 py-2 rounded-lg bg-light-secondary text-light-on-secondary text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {checkingPractice ? 'Checking...' : 'Check Answer'}
                          </button>
                        )}
                      </div>

                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setCurrentIdx((i) => (i > 0 ? i - 1 : activeSession.questions.length - 1))
                          }
                          className="px-4 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCurrentIdx((i) => (i + 1 < activeSession.questions.length ? i + 1 : 0))
                          }
                          className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
                        >
                          Next Question
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* Palette + Monitor */}
                  <aside className="lg:col-span-4 space-y-5">
                    <div className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-3">
                      <h3 className="font-title text-sm font-bold text-light-primary">
                        Question Palette ({activeSession.questions.length})
                      </h3>
                      <div className="grid grid-cols-5 gap-2">
                        {activeSession.questions.map((q, idx) => {
                          const isCur = idx === currentIdx;
                          const val = answers[q.questionId];
                          const isAns =
                            val !== undefined &&
                            val !== null &&
                            (typeof val === 'object'
                              ? Object.keys(val as Record<string, unknown>).length > 0
                              : String(val).trim() !== '');
                          const isMark = markedIds.includes(q.questionId);
                          return (
                            <button
                              key={q.questionId}
                              type="button"
                              onClick={() => setCurrentIdx(idx)}
                              className={`h-9 rounded-md font-mono text-xs font-bold border cursor-pointer ${
                                isCur
                                  ? 'bg-light-primary text-light-on-primary border-light-primary'
                                  : isMark
                                  ? 'bg-warning-container text-on-warning-container border-warning/40'
                                  : isAns
                                  ? 'bg-success-container text-on-success-container border-success/40'
                                  : 'bg-light-surface-container-low text-light-on-surface border-light-outline-variant'
                              }`}
                            >
                              {String(idx + 1).padStart(2, '0')}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="font-title text-sm font-bold text-light-primary">Proctoring Monitor</h3>
                        <span className="font-mono text-[11px] text-light-secondary">{faceStatus}</span>
                      </div>
                      <label className="flex items-start gap-2 text-[11px] text-light-on-surface-variant bg-light-surface-container-low p-2.5 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={consentAccepted}
                          onChange={(e) => setConsentAccepted(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          Consent to local browser webcam & tab-focus check (no raw video saved).
                        </span>
                      </label>
                      <div className="relative rounded-lg bg-dark-surface h-28 overflow-hidden flex items-center justify-center border border-light-outline-variant/40">
                        <video
                          ref={videoRef}
                          autoPlay
                          muted
                          playsInline
                          className={`w-full h-full object-cover ${cameraGranted ? 'block' : 'hidden'}`}
                        />
                        {!cameraGranted && (
                          <p className="text-[11px] text-dark-primary">Camera standby • Tab monitor active</p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => triggerGazeViolation('Gaze Off-Screen')}
                          className="px-2 py-1 rounded border border-light-outline-variant cursor-pointer"
                        >
                          Simulate Gaze Check
                        </button>
                        <button
                          type="button"
                          onClick={triggerTabViolation}
                          className="px-2 py-1 rounded border border-light-outline-variant cursor-pointer"
                        >
                          Simulate Tab Check
                        </button>
                      </div>
                      <div className="flex justify-between text-[11px] font-mono text-light-on-surface-variant">
                        <span>{gazeStatus}</span>
                        <span>Tabs: {tabStrikes}/3</span>
                      </div>
                      {teacherAlerts.length > 0 && (
                        <div className="space-y-1 max-h-24 overflow-y-auto text-[11px]">
                          {teacherAlerts.map((a, i) => (
                            <div key={i} className="p-1.5 rounded bg-light-error-container/50 text-light-on-error-container">
                              {a.ts} — {a.reason}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {/* SUBMITTED PERFORMANCE REPORT VIEW */}
            {submitResult && (
              <section className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-light-outline-variant/40">
                  <div>
                    <h2 className="font-display text-2xl text-light-primary">{submitResult.exam.title}</h2>
                    <p className="text-xs text-light-on-surface-variant">
                      Evaluation Status:{' '}
                      <span className="font-bold uppercase text-light-primary">
                        {submitResult.attempt.evaluationStatus.replace('_', ' ')}
                      </span>{' '}
                      • Mode: {submitResult.exam.mode === 'live_test' ? 'Live Test' : 'Practice'}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="px-4 py-2 rounded-xl bg-success-container text-on-success-container font-display text-xl font-bold">
                      {submitResult.attempt.totalScore} / {submitResult.attempt.maxScore}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSession(null);
                        setSubmitResult(null);
                      }}
                      className="px-4 py-2 rounded-xl bg-light-primary text-light-on-primary text-xs font-bold cursor-pointer"
                    >
                      Back to Exams
                    </button>
                  </div>
                </div>

                {/* Topic Breakdown */}
                <div className="space-y-2">
                  <h3 className="font-title text-sm font-bold text-light-primary">Topic-Wise Performance</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {submitResult.attempt.topicBreakdown.map((tb) => (
                      <div
                        key={tb.topic}
                        className="p-3.5 rounded-xl bg-light-surface-container-low border border-light-outline-variant/50 text-xs space-y-1"
                      >
                        <div className="flex justify-between font-bold text-light-primary">
                          <span>{tb.topic}</span>
                          <span>
                            {tb.marksEarned}/{tb.maxMarks}
                          </span>
                        </div>
                        <p className="text-light-on-surface-variant">
                          {tb.accuracyPct !== null
                            ? `${tb.accuracyPct}% Accuracy (${tb.correct}/${tb.total - tb.pendingManual} auto-graded)`
                            : `${tb.pendingManual} question(s) awaiting teacher review`}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {submitResult.answerKeyHidden && (
                  <div className="p-4 rounded-xl bg-warning-container/40 border border-warning/40 text-xs text-on-warning-container font-semibold">
                    Live Test Answer Keys & Solutions are currently locked until the assessment window closes or teacher evaluation completes.
                  </div>
                )}

                <div className="space-y-3">
                  <h3 className="font-title text-sm font-bold text-light-primary">Question Breakdown</h3>
                  {submitResult.questionResults.map((qr, idx) => (
                    <div
                      key={qr.questionId}
                      className="p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface space-y-1.5 text-xs"
                    >
                      <div className="flex justify-between font-bold text-light-primary">
                        <span>
                          Q{idx + 1} ({QUESTION_TYPE_LABELS[qr.questionType]}): {qr.prompt}
                        </span>
                        <span className="font-mono shrink-0 ml-2">
                          {qr.requiresManual ? 'Pending Review' : `${qr.marksEarned}/${qr.maxMarks}`}
                        </span>
                      </div>
                      <p className="text-light-on-surface-variant">
                        Your Answer:{' '}
                        <span className="font-semibold text-light-on-surface">
                          {qr.submittedAnswer !== null && qr.submittedAnswer !== undefined
                            ? typeof qr.submittedAnswer === 'object'
                              ? JSON.stringify(qr.submittedAnswer)
                              : String(qr.submittedAnswer)
                            : 'Not Answered'}
                        </span>
                      </p>
                      {!submitResult.answerKeyHidden && qr.correctAnswer && (
                        <p className="text-success font-semibold">Reference Key: {qr.correctAnswer}</p>
                      )}
                      {!submitResult.answerKeyHidden && qr.explanation && (
                        <p className="text-light-on-surface-variant">{qr.explanation}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* TAB 2: MY REPORTS & HISTORY */}
        {activeTab === 'reports' && (
          <section className="space-y-5">
            <div className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
              <h2 className="font-display text-xl text-light-primary">Past Attempts & Performance Reports</h2>
              {attempts.length === 0 ? (
                <p className="text-sm text-light-on-surface-variant">No exam attempts recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <tr>
                        <th className="py-2 pr-4">Exam</th>
                        <th className="py-2 pr-4">Mode</th>
                        <th className="py-2 pr-4">Score</th>
                        <th className="py-2 pr-4">Evaluation</th>
                        <th className="py-2 pr-4">Submitted</th>
                        <th className="py-2">Report</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant/40">
                      {attempts.map((a) => (
                        <tr key={a.attemptId}>
                          <td className="py-2.5 pr-4 font-semibold text-light-primary">
                            {a.examTitle || a.examId}
                          </td>
                          <td className="py-2.5 pr-4 uppercase">{a.mode.replace('_', ' ')}</td>
                          <td className="py-2.5 pr-4 font-mono font-bold">
                            {a.totalScore} / {a.maxScore}
                          </td>
                          <td className="py-2.5 pr-4">{a.evaluationStatus}</td>
                          <td className="py-2.5 pr-4 font-mono">
                            {(a.submittedAt || a.startedAt).slice(0, 16).replace('T', ' ')}
                          </td>
                          <td className="py-2.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenAttemptReport(a.attemptId)}
                              className="px-3 py-1 rounded-md bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                            >
                              View Report
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {selectedReview && (
              <div className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant/40 pb-3">
                  <div>
                    <h3 className="font-title text-lg font-bold text-light-primary">
                      Detailed Report: {selectedReview.exam?.title || selectedReview.attempt.examId}
                    </h3>
                    <p className="text-xs text-light-on-surface-variant">
                      Score: {selectedReview.attempt.totalScore}/{selectedReview.attempt.maxScore} (Auto:{' '}
                      {selectedReview.attempt.autoScore} + Manual: {selectedReview.attempt.manualScore}) •{' '}
                      {selectedReview.attempt.evaluationStatus}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedReview(null)}
                    className="px-3 py-1.5 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                  >
                    Close Report
                  </button>
                </div>

                <div className="space-y-3">
                  {selectedReview.questions.map((q, idx) => {
                    const mg = selectedReview.manualGrades[q.questionId];
                    const ans = selectedReview.attempt.answers[q.questionId];
                    return (
                      <div key={q.questionId} className="p-4 rounded-xl bg-light-surface border border-light-outline-variant/50 text-xs space-y-1.5">
                        <div className="flex justify-between font-bold text-light-primary">
                          <span>
                            Q{idx + 1} ({QUESTION_TYPE_LABELS[q.questionType]}): {q.prompt}
                          </span>
                          <span className="font-mono">Max {q.marks}</span>
                        </div>
                        <p>
                          Submitted:{' '}
                          <span className="font-semibold">
                            {ans !== undefined && ans !== null ? JSON.stringify(ans) : 'Not Answered'}
                          </span>
                        </p>
                        {!selectedReview.answerKeyHidden && q.correctAnswer && (
                          <p className="text-success font-semibold">Correct Key: {q.correctAnswer}</p>
                        )}
                        {mg && (
                          <p className="text-light-primary font-semibold">
                            Teacher Awarded: {mg.marks}/{q.marks}
                            {mg.feedback ? ` — "${mg.feedback}"` : ''}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: 6-TYPE QUESTION BANK STUDIO */}
        {isStaff && activeTab === 'bank' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-5 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
              <h2 className="font-display text-lg text-light-primary">Add Question (6 Types)</h2>
              <form onSubmit={handleCreateQuestion} className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold mb-1">Question Type</label>
                    <select
                      value={nqType}
                      onChange={(e) => setNqType(e.target.value as CbtQuestionType)}
                      className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                    >
                      <option value="mcq">MCQ (Multiple Choice)</option>
                      <option value="true_false">True / False</option>
                      <option value="short_answer">Short Answer</option>
                      <option value="long_answer">Long Answer (Subjective)</option>
                      <option value="fill_blank">Fill in the Blank</option>
                      <option value="matching">Matching Pairs</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Difficulty</label>
                    <select
                      value={nqDifficulty}
                      onChange={(e) => setNqDifficulty(e.target.value as 'Easy' | 'Medium' | 'Hard')}
                      className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                    >
                      <option value="Easy">Easy</option>
                      <option value="Medium">Medium</option>
                      <option value="Hard">Hard</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={nqSubject}
                    onChange={(e) => setNqSubject(e.target.value)}
                    placeholder="Subject"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    value={nqClass}
                    onChange={(e) => setNqClass(e.target.value)}
                    placeholder="Class"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    value={nqBoard}
                    onChange={(e) => setNqBoard(e.target.value)}
                    placeholder="Board"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={nqTopic}
                    onChange={(e) => setNqTopic(e.target.value)}
                    placeholder="Topic"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    type="number"
                    min={0.5}
                    step={0.5}
                    value={nqMarks}
                    onChange={(e) => setNqMarks(Number(e.target.value))}
                    placeholder="Marks"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    type="number"
                    min={0}
                    step={0.25}
                    value={nqNegMarks}
                    onChange={(e) => setNqNegMarks(Number(e.target.value))}
                    placeholder="-ve Marks"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>

                <textarea
                  rows={3}
                  value={nqPrompt}
                  onChange={(e) => setNqPrompt(e.target.value)}
                  placeholder="Enter full question prompt..."
                  className="w-full p-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />

                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={nqEquation}
                    onChange={(e) => setNqEquation(e.target.value)}
                    placeholder="Optional Equation / Formula"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    value={nqDiagram}
                    onChange={(e) => setNqDiagram(e.target.value)}
                    placeholder="Optional Diagram URL"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>

                {nqType === 'mcq' && (
                  <div className="space-y-2 p-3 rounded-xl bg-light-surface-container-low">
                    <p className="font-semibold">Options & Correct Index</p>
                    {nqOptions.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="nqMcqCorrect"
                          checked={nqMcqCorrect === String(idx)}
                          onChange={() => setNqMcqCorrect(String(idx))}
                        />
                        <input
                          value={opt}
                          onChange={(e) =>
                            setNqOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                          }
                          placeholder={`Option ${idx + 1}`}
                          className="flex-1 h-8 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {nqType === 'true_false' && (
                  <div className="flex gap-3 p-3 rounded-xl bg-light-surface-container-low">
                    {(['true', 'false'] as const).map((v) => (
                      <label key={v} className="flex items-center gap-1.5 font-semibold cursor-pointer">
                        <input
                          type="radio"
                          checked={nqTrueFalse === v}
                          onChange={() => setNqTrueFalse(v)}
                        />
                        {v.toUpperCase()}
                      </label>
                    ))}
                  </div>
                )}

                {(nqType === 'fill_blank' || nqType === 'short_answer' || nqType === 'long_answer') && (
                  <input
                    value={nqTextAnswer}
                    onChange={(e) => setNqTextAnswer(e.target.value)}
                    placeholder={
                      nqType === 'long_answer'
                        ? 'Model Answer Summary'
                        : 'Accepted Answer(s) separated by | e.g. 7|7.0|seven'
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                )}

                {nqType === 'matching' && (
                  <div className="space-y-2 p-3 rounded-xl bg-light-surface-container-low">
                    <div className="flex justify-between items-center">
                      <span className="font-semibold">Matching Pairs (Left → Right)</span>
                      <button
                        type="button"
                        onClick={() => setNqMatchPairs((prev) => [...prev, { left: '', right: '' }])}
                        className="px-2 py-0.5 rounded bg-light-primary text-light-on-primary cursor-pointer"
                      >
                        + Pair
                      </button>
                    </div>
                    {nqMatchPairs.map((pair, idx) => (
                      <div key={idx} className="grid grid-cols-2 gap-2">
                        <input
                          value={pair.left}
                          onChange={(e) =>
                            setNqMatchPairs((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, left: e.target.value } : p))
                            )
                          }
                          placeholder={`Left ${idx + 1}`}
                          className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                        />
                        <input
                          value={pair.right}
                          onChange={(e) =>
                            setNqMatchPairs((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, right: e.target.value } : p))
                            )
                          }
                          placeholder={`Right ${idx + 1}`}
                          className="h-8 px-2 rounded border border-light-outline-variant bg-light-surface"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <input
                  value={nqExplanation}
                  onChange={(e) => setNqExplanation(e.target.value)}
                  placeholder="Solution Explanation (shown in Practice / after Live Test)"
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />

                {nqType === 'long_answer' && (
                  <input
                    value={nqRubric}
                    onChange={(e) => setNqRubric(e.target.value)}
                    placeholder="Teacher Subjective Marking Rubric"
                    className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                )}

                <button
                  type="submit"
                  disabled={savingQuestion}
                  className="w-full py-2.5 rounded-xl bg-light-primary text-light-on-primary font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingQuestion ? 'Saving...' : 'Save to Question Bank'}
                </button>
              </form>

              <div className="pt-4 border-t border-light-outline-variant/50 space-y-2 text-xs">
                <p className="font-bold text-light-primary">AI Assisted Draft Generator</p>
                <div className="flex gap-2">
                  <input
                    value={aiTopic}
                    onChange={(e) => setAiTopic(e.target.value)}
                    placeholder="Topic"
                    className="flex-1 h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={aiCount}
                    onChange={(e) => setAiCount(Number(e.target.value))}
                    className="w-16 h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleAiGenerateToBank()}
                    className="px-3 py-2 rounded-lg bg-light-secondary text-light-on-secondary font-bold cursor-pointer disabled:opacity-50"
                  >
                    {aiLoading ? 'Generating...' : 'Generate'}
                  </button>
                </div>
              </div>
            </section>

            <section className="lg:col-span-7 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg text-light-primary">
                  Question Repository ({qbList.length})
                </h2>
                <div className="flex flex-wrap gap-2 text-xs">
                  <select
                    value={qbFilterType}
                    onChange={(e) => setQbFilterType(e.target.value)}
                    className="h-8 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="all">All 6 Types</option>
                    <option value="mcq">MCQ</option>
                    <option value="true_false">True/False</option>
                    <option value="fill_blank">Fill Blank</option>
                    <option value="short_answer">Short Answer</option>
                    <option value="long_answer">Long Answer</option>
                    <option value="matching">Matching</option>
                  </select>
                  <select
                    value={qbFilterSubject}
                    onChange={(e) => setQbFilterSubject(e.target.value)}
                    className="h-8 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="all">All Subjects</option>
                    <option value="Physics">Physics</option>
                    <option value="Chemistry">Chemistry</option>
                    <option value="Biology">Biology</option>
                    <option value="Mathematics">Mathematics</option>
                  </select>
                  <input
                    value={qbSearch}
                    onChange={(e) => setQbSearch(e.target.value)}
                    placeholder="Search prompt or topic..."
                    className="h-8 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
              </div>

              {qbLoading ? (
                <p className="text-xs text-light-on-surface-variant">Loading Question Bank...</p>
              ) : (
                <div className="space-y-2.5 max-h-[680px] overflow-y-auto pr-1">
                  {qbList.map((q) => (
                    <div
                      key={q.questionId}
                      className="p-3.5 rounded-xl border border-light-outline-variant/60 bg-light-surface text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded bg-light-primary text-light-on-primary font-bold">
                            {QUESTION_TYPE_LABELS[q.questionType]}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-light-surface-container font-semibold">
                            {q.subject} • {q.topic}
                          </span>
                          <span className="font-mono text-light-on-surface-variant">
                            {q.marks}M • {q.difficulty}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteQuestionBankItemApi(q.questionId);
                            void loadQuestionBank();
                          }}
                          className="text-light-error font-semibold cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                      <p className="font-semibold text-light-primary text-sm">{q.prompt}</p>
                      {q.correctAnswer && (
                        <p className="text-success font-mono">Key: {q.correctAnswer}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 4: BULK CSV / TSV IMPORTER */}
        {isStaff && activeTab === 'importer' && (
          <section className="rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl text-light-primary">
                  Bulk CSV / TSV Question Importer (All 6 Types)
                </h2>
                <p className="text-xs text-light-on-surface-variant">
                  Supports comma-separated CSV or tab-separated TSV spreadsheets with MCQ options separated by | and Matching pairs as Left=Right|Left2=Right2.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCsvText(SAMPLE_CSV_TEMPLATE)}
                  className="px-3.5 py-2 rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
                >
                  Load 6-Type Sample Template
                </button>
                <label className="px-3.5 py-2 rounded-lg bg-light-surface-container text-xs font-semibold cursor-pointer">
                  Upload CSV/TSV File
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const reader = new FileReader();
                      reader.onload = () => setCsvText(String(reader.result || ''));
                      reader.readAsText(file);
                    }}
                  />
                </label>
              </div>
            </div>

            <textarea
              rows={12}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="Paste CSV or TSV content with header row: questionType, subject, classLevel, board, topic, difficulty, marks, negativeMarks, prompt, options, matchPairs, correctAnswer, explanation, rubric"
              className="w-full p-3.5 rounded-xl border border-light-outline-variant bg-light-surface font-mono text-xs"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={importingCsv}
                onClick={() => void handleBulkCsvImport()}
                className="px-5 py-2.5 rounded-xl bg-light-primary text-light-on-primary text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {importingCsv ? 'Importing Rows...' : 'Import Into Question Bank'}
              </button>
              {importSummary && (
                <p className="text-xs font-semibold text-success">
                  Imported {importSummary.importedCount} question(s) • Row errors: {importSummary.errors.length}
                </p>
              )}
            </div>

            {importSummary && importSummary.errors.length > 0 && (
              <div className="p-3 rounded-xl bg-light-error-container/50 text-xs text-light-on-error-container space-y-1">
                {importSummary.errors.map((er, idx) => (
                  <p key={idx}>{er}</p>
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 5: EXAM BUILDER */}
        {isStaff && activeTab === 'builder' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-6 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
              <h2 className="font-display text-lg text-light-primary">Compose Practice or Live Test Exam</h2>
              <form onSubmit={handleCreateExam} className="space-y-3 text-xs">
                <input
                  value={exTitle}
                  onChange={(e) => setExTitle(e.target.value)}
                  placeholder="Exam Title (e.g., Sunday Scholarship Mock Test 01)"
                  className="w-full h-9 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
                />

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <select
                    value={exMode}
                    onChange={(e) => setExMode(e.target.value as 'practice' | 'live_test')}
                    className="h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface font-semibold"
                  >
                    <option value="practice">Practice Mode</option>
                    <option value="live_test">Live Test Mode</option>
                  </select>
                  <select
                    value={exBranch}
                    onChange={(e) => setExBranch(e.target.value as BranchId | 'all')}
                    className="h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                  >
                    <option value="all">All Branches</option>
                    <option value="sobhan">Sobhan HQ</option>
                    <option value="allalpatti">Allalpatti Branch</option>
                    <option value="online-global">Online Wing</option>
                  </select>
                  <input
                    type="number"
                    min={5}
                    value={exDuration}
                    onChange={(e) => setExDuration(Number(e.target.value))}
                    placeholder="Minutes"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={exSubject}
                    onChange={(e) => setExSubject(e.target.value)}
                    placeholder="Subject"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    value={exClass}
                    onChange={(e) => setExClass(e.target.value)}
                    placeholder="Class"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                  <input
                    value={exBoard}
                    onChange={(e) => setExBoard(e.target.value)}
                    placeholder="Board"
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>

                {exMode === 'live_test' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block mb-1 text-[11px] font-semibold">Opens At (Optional)</label>
                      <input
                        type="datetime-local"
                        value={exStartsAt}
                        onChange={(e) => setExStartsAt(e.target.value)}
                        className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block mb-1 text-[11px] font-semibold">Closes At (Optional)</label>
                      <input
                        type="datetime-local"
                        value={exEndsAt}
                        onChange={(e) => setExEndsAt(e.target.value)}
                        className="w-full h-9 px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-4 py-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exNegMarking}
                      onChange={(e) => setExNegMarking(e.target.checked)}
                    />
                    Enable Negative Marking
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exRandomize}
                      onChange={(e) => setExRandomize(e.target.checked)}
                    />
                    Randomize Question Order
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exShowAfterClose}
                      onChange={(e) => setExShowAfterClose(e.target.checked)}
                    />
                    Release Keys After Window Close
                  </label>
                </div>

                <div className="space-y-2 border-t border-light-outline-variant/50 pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-light-primary">
                      Select Questions ({exSelectedQIds.length} chosen)
                    </span>
                    <button
                      type="button"
                      onClick={() => setExSelectedQIds(qbList.map((q) => q.questionId))}
                      className="text-light-secondary font-semibold cursor-pointer"
                    >
                      Select All ({qbList.length})
                    </button>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {qbList.map((q) => {
                      const checked = exSelectedQIds.includes(q.questionId);
                      return (
                        <label
                          key={q.questionId}
                          className="flex items-start gap-2 p-2 rounded-lg border border-light-outline-variant/50 bg-light-surface cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setExSelectedQIds((prev) =>
                                e.target.checked
                                  ? [...prev, q.questionId]
                                  : prev.filter((id) => id !== q.questionId)
                              )
                            }
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-light-primary truncate">{q.prompt}</p>
                            <p className="text-[11px] text-light-on-surface-variant">
                              {QUESTION_TYPE_LABELS[q.questionType]} • {q.subject} • {q.marks}M
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingExam}
                  className="w-full py-2.5 rounded-xl bg-light-primary text-light-on-primary font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingExam ? 'Publishing...' : 'Publish Exam'}
                </button>
              </form>
            </section>

            <section className="lg:col-span-6 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
              <h2 className="font-display text-lg text-light-primary">Configured Assessments ({exams.length})</h2>
              <div className="space-y-2.5 max-h-[600px] overflow-y-auto">
                {exams.map((ex) => (
                  <div
                    key={ex.examId}
                    className="p-3.5 rounded-xl border border-light-outline-variant/60 bg-light-surface text-xs flex items-center justify-between gap-3"
                  >
                    <div>
                      <p className="font-bold text-light-primary">{ex.title}</p>
                      <p className="text-light-on-surface-variant">
                        {ex.mode.replace('_', ' ').toUpperCase()} • {ex.questionCount} Qs • {ex.totalMarks}M •{' '}
                        {ex.publishStatus}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await updateExamApi(ex.examId, {
                            publishStatus: ex.publishStatus === 'published' ? 'draft' : 'published',
                          });
                          void loadExamsAndAttempts();
                        }}
                        className="px-2.5 py-1 rounded border border-light-outline-variant font-semibold cursor-pointer"
                      >
                        {ex.publishStatus === 'published' ? 'Unpublish' : 'Publish'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteExamApi(ex.examId);
                          void loadExamsAndAttempts();
                        }}
                        className="text-light-error font-semibold cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* TAB 6: SUBJECTIVE GRADING QUEUE */}
        {isStaff && activeTab === 'grading' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-5 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg text-light-primary">Grading Queue</h2>
                <select
                  value={gradingFilter}
                  onChange={(e) => setGradingFilter(e.target.value as 'pending_review' | 'all' | 'graded')}
                  className="h-8 px-2 rounded-lg border border-light-outline-variant text-xs"
                >
                  <option value="pending_review">Pending Subjective Review</option>
                  <option value="graded">Graded</option>
                  <option value="all">All Attempts</option>
                </select>
              </div>
              <div className="space-y-2 max-h-[600px] overflow-y-auto">
                {gradingAttempts.length === 0 ? (
                  <p className="text-xs text-light-on-surface-variant">No attempts match this status.</p>
                ) : (
                  gradingAttempts.map((a) => (
                    <button
                      key={a.attemptId}
                      type="button"
                      onClick={() => void openGradeAttempt(a.attemptId)}
                      className="w-full text-left p-3.5 rounded-xl border border-light-outline-variant/60 bg-light-surface hover:bg-light-surface-container-low text-xs space-y-1 cursor-pointer"
                    >
                      <div className="flex justify-between font-bold text-light-primary">
                        <span>{a.studentName}</span>
                        <span className="font-mono">
                          {a.totalScore}/{a.maxScore}
                        </span>
                      </div>
                      <p className="text-light-on-surface-variant">
                        {a.examTitle || a.examId} • {a.evaluationStatus}
                      </p>
                    </button>
                  ))
                )}
              </div>
            </section>

            <section className="lg:col-span-7 rounded-2xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
              {!activeGradeTarget ? (
                <p className="text-sm text-light-on-surface-variant">
                  Select an attempt from the grading queue to review answers and assign subjective marks.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant/40 pb-3">
                    <div>
                      <h3 className="font-title text-base font-bold text-light-primary">
                        Grading: {activeGradeTarget.attempt.studentName}
                      </h3>
                      <p className="text-xs text-light-on-surface-variant">
                        {activeGradeTarget.exam?.title || activeGradeTarget.attempt.examId} • Current Auto:{' '}
                        {activeGradeTarget.attempt.autoScore} / Max {activeGradeTarget.attempt.maxScore}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={savingGrades}
                      onClick={() => void handleSaveManualGrades()}
                      className="px-4 py-2 rounded-xl bg-success text-on-success text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {savingGrades ? 'Saving...' : 'Publish Final Grade'}
                    </button>
                  </div>

                  <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                    {activeGradeTarget.questions.map((q, idx) => {
                      const ans = activeGradeTarget.attempt.answers[q.questionId];
                      const currentInput = gradeInputs[q.questionId];
                      const showGraderBox =
                        q.questionType === 'long_answer' ||
                        q.questionType === 'short_answer' ||
                        Boolean(currentInput);
                      return (
                        <div
                          key={q.questionId}
                          className="p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface text-xs space-y-2"
                        >
                          <div className="flex justify-between font-bold text-light-primary">
                            <span>
                              Q{idx + 1} ({QUESTION_TYPE_LABELS[q.questionType]}): {q.prompt}
                            </span>
                            <span className="font-mono shrink-0 ml-2">Max {q.marks}</span>
                          </div>
                          <p className="p-2.5 rounded-lg bg-light-surface-container-low">
                            <span className="font-semibold">Student Response:</span>{' '}
                            {ans !== undefined && ans !== null ? JSON.stringify(ans) : 'Not Answered'}
                          </p>
                          {q.rubric && (
                            <p className="text-light-secondary font-semibold">Rubric: {q.rubric}</p>
                          )}
                          {showGraderBox ? (
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                              <div>
                                <label className="block mb-1 font-semibold">Award Marks (0–{q.marks})</label>
                                <input
                                  type="number"
                                  min={0}
                                  max={q.marks}
                                  step={0.5}
                                  value={currentInput?.marks ?? 0}
                                  onChange={(e) =>
                                    setGradeInputs((prev) => ({
                                      ...prev,
                                      [q.questionId]: {
                                        marks: Number(e.target.value),
                                        feedback: prev[q.questionId]?.feedback || '',
                                      },
                                    }))
                                  }
                                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block mb-1 font-semibold">Faculty Feedback</label>
                                <input
                                  value={currentInput?.feedback || ''}
                                  onChange={(e) =>
                                    setGradeInputs((prev) => ({
                                      ...prev,
                                      [q.questionId]: {
                                        marks: prev[q.questionId]?.marks ?? 0,
                                        feedback: e.target.value,
                                      },
                                    }))
                                  }
                                  placeholder="Optional explanation or remarks..."
                                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest"
                                />
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setGradeInputs((prev) => ({
                                  ...prev,
                                  [q.questionId]: { marks: q.marks, feedback: '' },
                                }))
                              }
                              className="text-light-secondary underline cursor-pointer"
                            >
                              Override / Grade Manually
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Integrity Review & Appeal Modal */}
      {pausedReason && activeSession && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest border-2 border-light-error p-6 space-y-4 shadow-2xl">
            <h2 className="font-display text-xl text-light-error">Examination Paused for Review</h2>
            <p className="text-sm text-light-on-surface">{pausedReason}</p>
            <textarea
              rows={2}
              value={appealNote}
              onChange={(e) => setAppealNote(e.target.value)}
              disabled={appealSubmitted}
              placeholder="Explain webcam interruption, glare, or accidental tab press..."
              className="w-full p-2.5 rounded-lg border border-light-outline-variant text-xs"
            />
            {!appealSubmitted ? (
              <button
                type="button"
                onClick={() => {
                  recordIntegrity(
                    'appeal_requested',
                    appealNote || `Student appeal (${gazeStrikes + tabStrikes} strikes)`,
                    'pending_review'
                  );
                  setAppealSubmitted(true);
                  setPausedReason(null);
                  showToast('Review appeal logged — you may resume your test.');
                }}
                className="w-full py-2.5 rounded-xl bg-light-primary text-light-on-primary text-xs font-bold cursor-pointer"
              >
                Submit Non-Punitive Appeal & Resume
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setPausedReason(null)}
                className="w-full py-2.5 rounded-xl bg-light-primary text-light-on-primary text-xs font-bold cursor-pointer"
              >
                Resume Test
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
