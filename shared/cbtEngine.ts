export type CbtQuestionType =
  | 'mcq'
  | 'true_false'
  | 'short_answer'
  | 'long_answer'
  | 'fill_blank'
  | 'matching';

export interface MatchPair {
  left: string;
  right: string;
}

export interface ParsedQuestionInput {
  questionType: CbtQuestionType;
  subject: string;
  classLevel: string;
  board: string;
  chapter: string;
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  marks: number;
  negativeMarks: number;
  collectionTag: string;
  prompt: string;
  diagramUrl: string;
  equationLatex: string;
  options: string[];
  matchPairs: MatchPair[];
  correctAnswer: string;
  explanation: string;
  rubric: string;
  source: 'manual' | 'csv_import' | 'ai_generated';
}

export interface GradingQuestionRow {
  questionId: string;
  questionType: CbtQuestionType;
  subject: string;
  topic: string;
  marks: number;
  negativeMarks: number;
  options: string[];
  matchPairs: MatchPair[];
  correctAnswer: string;
  explanation: string;
  rubric: string;
}

export interface QuestionGradeOutcome {
  questionId: string;
  topic: string;
  questionType: CbtQuestionType;
  answered: boolean;
  requiresManual: boolean;
  isCorrect: boolean | null;
  marksEarned: number;
  maxMarks: number;
  negativeDeducted: number;
}

export interface TopicBreakdownItem {
  topic: string;
  correct: number;
  total: number;
  pendingManual: number;
  marksEarned: number;
  maxMarks: number;
  accuracyPct: number | null;
}

const VALID_TYPES = new Set<CbtQuestionType>([
  'mcq',
  'true_false',
  'short_answer',
  'long_answer',
  'fill_blank',
  'matching',
]);

export function normalizeQuestionType(raw: string | undefined | null): CbtQuestionType {
  const s = String(raw || 'mcq')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (s === 'subj' || s === 'subjective' || s === 'essay') return 'long_answer';
  if (s === 'short') return 'short_answer';
  if (s === 'long') return 'long_answer';
  if (s === 'tf' || s === 'true/false' || s === 'boolean') return 'true_false';
  if (s === 'fill' || s === 'fib' || s === 'fill_in_blank' || s === 'fill_in_the_blank') return 'fill_blank';
  if (s === 'match' || s === 'match_pairs') return 'matching';
  return VALID_TYPES.has(s as CbtQuestionType) ? (s as CbtQuestionType) : 'mcq';
}

export function normalizeDifficulty(raw: string | undefined | null): 'Easy' | 'Medium' | 'Hard' {
  const s = String(raw || 'Medium').trim().toLowerCase();
  if (s === 'easy') return 'Easy';
  if (s === 'hard' || s === 'difficult') return 'Hard';
  return 'Medium';
}

function splitDelimitedRows(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export function parseMatchPairsString(raw: string): MatchPair[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<{ left?: string; right?: string }>;
      if (Array.isArray(parsed)) {
        return parsed
          .map((p) => ({ left: String(p.left || '').trim(), right: String(p.right || '').trim() }))
          .filter((p) => p.left && p.right);
      }
    } catch {
      // fall through
    }
  }
  return trimmed
    .split(/\s*[|;]\s*/)
    .map((pair) => {
      const sepIdx = pair.includes('->') ? pair.indexOf('->') : pair.includes('=') ? pair.indexOf('=') : pair.indexOf(':');
      if (sepIdx === -1) return null;
      const left = pair.slice(0, sepIdx).trim();
      const right = pair.slice(sepIdx + (pair.includes('->') ? 2 : 1)).trim();
      return left && right ? { left, right } : null;
    })
    .filter((p): p is MatchPair => Boolean(p));
}

export function parseQuestionCsvOrTsv(rawText: string): {
  questions: ParsedQuestionInput[];
  errors: string[];
} {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { questions: [], errors: ['CSV/TSV input is empty.'] };
  }

  const firstLine = cleaned.split(/\r?\n/)[0] || '';
  const delimiter: ',' | '\t' =
    (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? '\t' : ',';

  const matrix = splitDelimitedRows(cleaned, delimiter);
  if (matrix.length < 2) {
    return {
      questions: [],
      errors: ['CSV/TSV must include a header row and at least one question row.'],
    };
  }

  const rawHeaders = matrix[0].map((h) =>
    h
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
  );

  const questions: ParsedQuestionInput[] = [];
  const errors: string[] = [];

  for (let rIdx = 1; rIdx < matrix.length; rIdx += 1) {
    const row = matrix[rIdx];
    const map: Record<string, string> = {};
    rawHeaders.forEach((h, cIdx) => {
      map[h] = (row[cIdx] || '').trim();
    });

    const prompt = map.prompt || map.question || map.question_text || '';
    const subject = map.subject || 'Science';
    const classLevel = map.class_level || map.class || map.grade || 'Class 12';
    if (!prompt) {
      errors.push(`Row ${rIdx + 1}: Missing required prompt/question.`);
      continue;
    }

    const qType = normalizeQuestionType(map.question_type || map.type);
    const optionsRaw = map.options || map.choices || '';
    let options = optionsRaw
      ? optionsRaw
          .split(/\s*[|;]\s*/)
          .map((o) => o.trim())
          .filter(Boolean)
      : [];
    if (options.length === 0 && (map.option_a || map.option_b)) {
      options = [map.option_a, map.option_b, map.option_c, map.option_d].filter(Boolean);
    }
    if (qType === 'true_false' && options.length === 0) {
      options = ['True', 'False'];
    }

    const matchPairs = qType === 'matching' ? parseMatchPairsString(map.match_pairs || map.pairs || map.options || '') : [];

    const marksNum = Number(map.marks);
    const negNum = Number(map.negative_marks);

    questions.push({
      questionType: qType,
      subject,
      classLevel,
      board: map.board || 'All',
      chapter: map.chapter || '',
      topic: map.topic || subject,
      difficulty: normalizeDifficulty(map.difficulty),
      marks: Number.isFinite(marksNum) && marksNum > 0 ? marksNum : 1,
      negativeMarks: Number.isFinite(negNum) && negNum >= 0 ? negNum : 0,
      collectionTag: map.collection_tag || map.collection || map.tag || '',
      prompt,
      diagramUrl: map.diagram_url || '',
      equationLatex: map.equation_latex || map.latex || '',
      options,
      matchPairs,
      correctAnswer: map.correct_answer || map.answer || '',
      explanation: map.explanation || '',
      rubric: map.rubric || '',
      source: 'csv_import',
    });
  }

  return { questions, errors };
}

function normAnswer(val: unknown): string {
  return String(val ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function gradeQuestionAnswer(
  q: GradingQuestionRow,
  rawAnswer: unknown,
  negativeMarkingEnabled: boolean
): QuestionGradeOutcome {
  const maxMarks = Math.max(0.5, Number(q.marks || 1));
  const negPenalty = negativeMarkingEnabled ? Math.max(0, Number(q.negativeMarks || 0)) : 0;

  if (q.questionType === 'long_answer') {
    const answered = String(rawAnswer ?? '').trim().length > 0;
    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered,
      requiresManual: true,
      isCorrect: null,
      marksEarned: 0,
      maxMarks,
      negativeDeducted: 0,
    };
  }

  if (q.questionType === 'short_answer' && !q.correctAnswer.trim()) {
    const answered = String(rawAnswer ?? '').trim().length > 0;
    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered,
      requiresManual: true,
      isCorrect: null,
      marksEarned: 0,
      maxMarks,
      negativeDeducted: 0,
    };
  }

  if (q.questionType === 'matching') {
    const pairs = q.matchPairs || [];
    const ansObj =
      rawAnswer && typeof rawAnswer === 'object' && !Array.isArray(rawAnswer)
        ? (rawAnswer as Record<string, string>)
        : {};
    const answered = pairs.some((p) => String(ansObj[p.left] ?? '').trim().length > 0);
    if (!answered || pairs.length === 0) {
      return {
        questionId: q.questionId,
        topic: q.topic || q.subject,
        questionType: q.questionType,
        answered: false,
        requiresManual: false,
        isCorrect: false,
        marksEarned: 0,
        maxMarks,
        negativeDeducted: 0,
      };
    }
    let matched = 0;
    for (const pair of pairs) {
      if (normAnswer(ansObj[pair.left]) === normAnswer(pair.right)) {
        matched += 1;
      }
    }
    const ratio = matched / pairs.length;
    const isAllCorrect = matched === pairs.length;
    const marksEarned = matched > 0 ? Math.round(ratio * maxMarks * 100) / 100 : -negPenalty;
    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered: true,
      requiresManual: false,
      isCorrect: isAllCorrect,
      marksEarned,
      maxMarks,
      negativeDeducted: matched === 0 ? negPenalty : 0,
    };
  }

  if (q.questionType === 'mcq') {
    const answered = rawAnswer !== undefined && rawAnswer !== null && String(rawAnswer).trim() !== '';
    if (!answered) {
      return {
        questionId: q.questionId,
        topic: q.topic || q.subject,
        questionType: q.questionType,
        answered: false,
        requiresManual: false,
        isCorrect: false,
        marksEarned: 0,
        maxMarks,
        negativeDeducted: 0,
      };
    }
    const corrRaw = q.correctAnswer.trim();
    const corrIdx = /^\d+$/.test(corrRaw)
      ? Number(corrRaw)
      : q.options.findIndex((opt) => normAnswer(opt) === normAnswer(corrRaw));
    const subIdx =
      typeof rawAnswer === 'number'
        ? rawAnswer
        : /^\d+$/.test(String(rawAnswer).trim())
        ? Number(String(rawAnswer).trim())
        : q.options.findIndex((opt) => normAnswer(opt) === normAnswer(rawAnswer));

    const isCorrect =
      (corrIdx >= 0 && subIdx === corrIdx) || (corrRaw !== '' && normAnswer(rawAnswer) === normAnswer(corrRaw));

    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered: true,
      requiresManual: false,
      isCorrect,
      marksEarned: isCorrect ? maxMarks : -negPenalty,
      maxMarks,
      negativeDeducted: isCorrect ? 0 : negPenalty,
    };
  }

  if (q.questionType === 'true_false') {
    const rawStr = normAnswer(rawAnswer);
    if (!rawStr) {
      return {
        questionId: q.questionId,
        topic: q.topic || q.subject,
        questionType: q.questionType,
        answered: false,
        requiresManual: false,
        isCorrect: false,
        marksEarned: 0,
        maxMarks,
        negativeDeducted: 0,
      };
    }
    const toBool = (s: string): 'true' | 'false' | '' => {
      if (s === 'true' || s === 't' || s === '0' || s === 'yes') return 'true';
      if (s === 'false' || s === 'f' || s === '1' || s === 'no') return 'false';
      return '';
    };
    const isCorrect = toBool(rawStr) !== '' && toBool(rawStr) === toBool(normAnswer(q.correctAnswer));
    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered: true,
      requiresManual: false,
      isCorrect,
      marksEarned: isCorrect ? maxMarks : -negPenalty,
      maxMarks,
      negativeDeducted: isCorrect ? 0 : negPenalty,
    };
  }

  // fill_blank & key-backed short_answer
  const subNorm = normAnswer(rawAnswer);
  if (!subNorm) {
    return {
      questionId: q.questionId,
      topic: q.topic || q.subject,
      questionType: q.questionType,
      answered: false,
      requiresManual: false,
      isCorrect: false,
      marksEarned: 0,
      maxMarks,
      negativeDeducted: 0,
    };
  }
  const accepted = q.correctAnswer
    .split(/\s*[|;]\s*/)
    .map(normAnswer)
    .filter(Boolean);
  const isCorrect = accepted.includes(subNorm);
  return {
    questionId: q.questionId,
    topic: q.topic || q.subject,
    questionType: q.questionType,
    answered: true,
    requiresManual: false,
    isCorrect,
    marksEarned: isCorrect ? maxMarks : -negPenalty,
    maxMarks,
    negativeDeducted: isCorrect ? 0 : negPenalty,
  };
}

export function buildTopicBreakdown(outcomes: QuestionGradeOutcome[]): TopicBreakdownItem[] {
  const map = new Map<
    string,
    { correct: number; total: number; pendingManual: number; marksEarned: number; maxMarks: number }
  >();
  for (const out of outcomes) {
    const key = out.topic || 'General';
    const cur = map.get(key) || { correct: 0, total: 0, pendingManual: 0, marksEarned: 0, maxMarks: 0 };
    cur.total += 1;
    if (out.requiresManual) cur.pendingManual += 1;
    else if (out.isCorrect) cur.correct += 1;
    cur.marksEarned += out.marksEarned;
    cur.maxMarks += out.maxMarks;
    map.set(key, cur);
  }
  return Array.from(map.entries()).map(([topic, stat]) => {
    const autoTotal = stat.total - stat.pendingManual;
    return {
      topic,
      correct: stat.correct,
      total: stat.total,
      pendingManual: stat.pendingManual,
      marksEarned: Math.round(stat.marksEarned * 100) / 100,
      maxMarks: Math.round(stat.maxMarks * 100) / 100,
      accuracyPct: autoTotal > 0 ? Math.round((stat.correct / autoTotal) * 100) : null,
    };
  });
}

export function shuffleQuestionIds(ids: string[]): string[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export interface SeedQuestionItem extends ParsedQuestionInput {
  questionId: string;
}

export const BASELINE_QUESTION_BANK: SeedQuestionItem[] = [
  {
    questionId: 'qb-bio-dna-1',
    questionType: 'mcq',
    subject: 'Biology',
    classLevel: 'Class 12',
    board: 'CBSE',
    chapter: 'Ch. 6: Molecular Basis of Inheritance',
    topic: 'DNA Replication',
    difficulty: 'Medium',
    marks: 4,
    negativeMarks: 1,
    collectionTag: 'neet-bio-core',
    prompt: 'Which enzyme synthesizes the new DNA strand in the 5′ → 3′ direction during replication?',
    diagramUrl: '',
    equationLatex: '5^{\\prime} \\rightarrow 3^{\\prime}\\text{ Polymerization}',
    options: ['DNA Helicase', 'DNA Polymerase III', 'RNA Primase', 'DNA Ligase'],
    matchPairs: [],
    correctAnswer: '1',
    explanation: 'DNA Polymerase III adds deoxyribonucleotides at the free 3′-OH end, elongating strictly 5′ → 3′.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-bio-heart-2',
    questionType: 'mcq',
    subject: 'Biology',
    classLevel: 'Class 12',
    board: 'CBSE',
    chapter: 'Ch. 18: Body Fluids & Circulation',
    topic: 'Cardiac Cycle',
    difficulty: 'Easy',
    marks: 4,
    negativeMarks: 1,
    collectionTag: 'neet-bio-core',
    prompt: 'During ventricular systole, the "Lub" heart sound is produced primarily by the closure of:',
    diagramUrl: '',
    equationLatex: '',
    options: [
      'Semilunar valves',
      'Tricuspid and Bicuspid (Mitral) valves',
      'Sinoatrial node aperture',
      'Coronary sinus valve',
    ],
    matchPairs: [],
    correctAnswer: '1',
    explanation: 'The first heart sound S1 ("Lub") corresponds to rapid closure of the AV valves at systole onset.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-chem-vsepr-3',
    questionType: 'mcq',
    subject: 'Chemistry',
    classLevel: 'Class 11',
    board: 'All',
    chapter: 'Ch. 4: Chemical Bonding',
    topic: 'Chemical Bonding',
    difficulty: 'Medium',
    marks: 4,
    negativeMarks: 1,
    collectionTag: 'jee-chem-bonding',
    prompt: 'Why is the H–O–H bond angle in water (104.5°) smaller than the ideal tetrahedral angle (109.5°)?',
    diagramUrl: '',
    equationLatex: '\\text{lp–lp} > \\text{lp–bp} > \\text{bp–bp}',
    options: [
      'Oxygen has sp² hybridization',
      'Hydrogen atoms attract each other',
      'Two lone pairs on oxygen exert greater repulsion on bond pairs',
      'Dipole-dipole attraction pulls hydrogens together',
    ],
    matchPairs: [],
    correctAnswer: '2',
    explanation: 'Two non-bonding lone pairs on oxygen compress the O–H bonds from 109.5° down to 104.5°.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-phy-solenoid-4',
    questionType: 'true_false',
    subject: 'Physics',
    classLevel: 'Class 12',
    board: 'All',
    chapter: 'Ch. 4: Moving Charges & Magnetism',
    topic: 'Electromagnetism',
    difficulty: 'Easy',
    marks: 2,
    negativeMarks: 0,
    collectionTag: 'board-physics-core',
    prompt: 'Inside a long current-carrying ideal solenoid, the magnetic field is uniform and parallel to its central axis.',
    diagramUrl: '',
    equationLatex: 'B = \\mu_0 n I',
    options: ['True', 'False'],
    matchPairs: [],
    correctAnswer: 'True',
    explanation: 'By Ampere’s Circuital Law, B = μ₀nI inside an ideal solenoid is uniform and axial.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-bio-atp-5',
    questionType: 'fill_blank',
    subject: 'Biology',
    classLevel: 'Class 11',
    board: 'All',
    chapter: 'Cell: The Unit of Life',
    topic: 'Cell Organelles',
    difficulty: 'Easy',
    marks: 2,
    negativeMarks: 0,
    collectionTag: 'neet-bio-core',
    prompt: 'The membrane-bound eukaryotic organelle responsible for oxidative phosphorylation and ATP synthesis is ________.',
    diagramUrl: '',
    equationLatex: '',
    options: [],
    matchPairs: [],
    correctAnswer: 'mitochondria|mitochondrion',
    explanation: 'The inner mitochondrial membrane cristae house the electron transport chain and F₀-F₁ ATP synthase.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-math-trig-6',
    questionType: 'mcq',
    subject: 'Mathematics',
    classLevel: 'Class 10',
    board: 'All',
    chapter: 'Ch. 8: Trigonometry',
    topic: 'Trigonometric Identities',
    difficulty: 'Hard',
    marks: 4,
    negativeMarks: 1,
    collectionTag: 'class10-math-trig',
    prompt: 'If sin θ + cos θ = √2 cos(90° − θ), what is the value of cot θ?',
    diagramUrl: '',
    equationLatex: '\\sin\\theta + \\cos\\theta = \\sqrt{2}\\sin\\theta',
    options: ['√2 − 1', '√2 + 1', '1 / √2', '2'],
    matchPairs: [],
    correctAnswer: '0',
    explanation: 'Since cos(90° − θ) = sin θ, we get sin θ + cos θ = √2 sin θ ⇒ cos θ = (√2 − 1) sin θ ⇒ cot θ = √2 − 1.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-sci-match-7',
    questionType: 'matching',
    subject: 'Biology',
    classLevel: 'Class 12',
    board: 'All',
    chapter: 'Ch. 6: Genetics',
    topic: 'Lac Operon & Organelles',
    difficulty: 'Medium',
    marks: 4,
    negativeMarks: 0,
    collectionTag: 'neet-bio-core',
    prompt: 'Match each cellular/molecular component to its primary biological function:',
    diagramUrl: '',
    equationLatex: '',
    options: [],
    matchPairs: [
      { left: 'Allolactose', right: 'Lac Operon Inducer' },
      { left: 'DNA Helicase', right: 'Unwinds DNA Double Helix' },
      { left: 'Golgi Apparatus', right: 'Packaging & Secretion' },
      { left: 'Mitral Valve', right: 'Left Atrium to Left Ventricle' },
    ],
    correctAnswer: 'matching_pairs',
    explanation: 'Allolactose inactivates the lac repressor; Helicase breaks H-bonds; Golgi packages proteins; Mitral guards left AV opening.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-phy-optics-8',
    questionType: 'short_answer',
    subject: 'Physics',
    classLevel: 'Class 10',
    board: 'CBSE',
    chapter: 'Light: Reflection & Refraction',
    topic: 'Optics',
    difficulty: 'Easy',
    marks: 2,
    negativeMarks: 0,
    collectionTag: 'board-physics-core',
    prompt: 'State the SI unit of optical power of a lens.',
    diagramUrl: '',
    equationLatex: 'P = \\frac{1}{f(\\text{m})}',
    options: [],
    matchPairs: [],
    correctAnswer: 'dioptre|diopter|d|m^-1',
    explanation: 'One dioptre (D) is the power of a lens whose focal length is 1 metre.',
    rubric: '',
    source: 'manual',
  },
  {
    questionId: 'qb-bio-meselson-9',
    questionType: 'long_answer',
    subject: 'Biology',
    classLevel: 'Class 12',
    board: 'CBSE',
    chapter: 'Ch. 6: Molecular Basis of Inheritance',
    topic: 'Semi-Conservative Replication',
    difficulty: 'Medium',
    marks: 5,
    negativeMarks: 0,
    collectionTag: 'neet-bio-core',
    prompt:
      'Explain the Meselson and Stahl experiment using ¹⁵N and ¹⁴N isotopes to prove semi-conservative DNA replication. Describe CsCl density bands after Generation I and II.',
    diagramUrl: '',
    equationLatex: '',
    options: [],
    matchPairs: [],
    correctAnswer: '',
    explanation:
      'Generation I yields a single intermediate hybrid band (¹⁵N/¹⁴N); Generation II splits 50% hybrid + 50% light (¹⁴N/¹⁴N).',
    rubric: '2 marks for ¹⁵N/¹⁴N experimental setup; 1.5 marks for Gen I hybrid band; 1.5 marks for Gen II 1:1 ratio.',
    source: 'manual',
  },
];
