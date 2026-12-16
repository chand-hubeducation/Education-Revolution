import React, { useEffect, useMemo, useState } from 'react';
import { AdminLayout } from '../components/AdminLayout';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAnyAdminRole } from '../services/authService';
import {
  approveAdminAdmission,
  convertAdminEnquiryApi,
  convertEnquiryToAdmitted,
  createBatchApi,
  deleteAdminEnquiryApi,
  deleteAdminStudentApi,
  deleteBatchApi,
  dispatchWhatsAppMessage,
  fetchAdminTeachers,
  issueStudentActivationTokenApi,
  rejectAdminAdmission,
  transferStudentBranchApi,
  updateAdminEnquiryApi,
  updateAdminStudent,
  updateBatchApi,
} from '../services/apiService';
import {
  AdmissionApplicationItem,
  AdmissionStatus,
  BatchRecordItem,
  BranchId,
  EnquiryCrmStatus,
  EnquiryRecordItem,
  StudentRecord,
  TeacherAccountSummary,
} from '../types';
import { downloadCsvFile } from '../utils/csvExport';

type ManagementTab = 'directory' | 'enquiries' | 'admissions' | 'batches' | 'audit';

const SUBJECT_OPTIONS = ['Biology', 'Physics', 'Chemistry', 'Mathematics', 'Science', 'English', 'Social Science'];

const CRM_STATUSES: Array<'All' | EnquiryCrmStatus> = [
  'All',
  'New',
  'New Enquiry',
  'Contacted',
  'Follow-up',
  'Admission confirmed',
  'Not interested',
  'Rejected',
];

function sanitizePhoneForWa(phone: string): string {
  return phone.replace(/[^\d]/g, '');
}

export const StudentManagement: React.FC = () => {
  const {
    currentUser,
    students,
    createStudent,
    enquiries,
    batches,
    feePlans,
    admissionApplications,
    serverAuditLogs,
    refreshAdminInbox,
    navigate,
    showToast,
  } = useApp();

  const isSuperAdmin = isAnyAdminRole(currentUser?.role);
  const defaultBranchId: BranchId =
    (currentUser?.role === 'branch_manager' || (currentUser?.role === 'admin' && currentUser?.branchScope !== 'all')) &&
    currentUser.branchId
      ? currentUser.branchId
      : 'sobhan';

  const [activeTab, setActiveTab] = useState<ManagementTab>('directory');
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('All Classes');
  const [batchFilter, setBatchFilter] = useState('All Batches');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [waBusy, setWaBusy] = useState(false);

  const [teachersList, setTeachersList] = useState<TeacherAccountSummary[]>([]);
  const [printStudent, setPrintStudent] = useState<StudentRecord | null>(null);

  // Add student modal & one-time credential reveal
  const [showAddModal, setShowAddModal] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [newGuardian, setNewGuardian] = useState('');
  const [newMotherName, setNewMotherName] = useState('');
  const [newDob, setNewDob] = useState('');
  const [newGender, setNewGender] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newAdmissionDate, setNewAdmissionDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newAssignedTeacherUid, setNewAssignedTeacherUid] = useState('');
  const [newAdmissionNumber, setNewAdmissionNumber] = useState('');
  const [newStudentId, setNewStudentId] = useState('');
  const [newRollNo, setNewRollNo] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newBranchId, setNewBranchId] = useState<BranchId>(defaultBranchId);
  const [newClass, setNewClass] = useState('Class 12');
  const [newBatch, setNewBatch] = useState('Bio-A');
  const [newBoard, setNewBoard] = useState('CBSE');
  const [newDistrict, setNewDistrict] = useState('Darbhanga');
  const [newState, setNewState] = useState('Bihar');
  const [newCity, setNewCity] = useState('');
  const [newCountry, setNewCountry] = useState('');
  const [newSubjects, setNewSubjects] = useState<string[]>(['Biology']);
  const [newFeePlanId, setNewFeePlanId] = useState('');
  const [newFeeAmount, setNewFeeAmount] = useState<string>('2500');
  const [newDiscountAmount, setNewDiscountAmount] = useState<string>('0');
  const [newDiscountReason, setNewDiscountReason] = useState('');
  const [newPaidAmount, setNewPaidAmount] = useState<string>('0');

  const [credentialReveal, setCredentialReveal] = useState<{
    studentId: string;
    admissionNumber?: string | null;
    fullName: string;
    phoneNumber: string;
    email: string;
    batchCapacityWarning?: string | null;
  } | null>(null);

  const [activationTokenBusy, setActivationTokenBusy] = useState(false);
  const [issuedActivationData, setIssuedActivationData] = useState<{
    studentId: string;
    fullName: string;
    resetToken: string;
    activationPath: string;
    expiresAt: number;
  } | null>(null);

  // Admin student edit form
  const [editBranch, setEditBranch] = useState<BranchId>('sobhan');
  const [editClass, setEditClass] = useState('Class 12');
  const [editBatch, setEditBatch] = useState('Bio-A');
  const [editRollNo, setEditRollNo] = useState('');
  const [editSession, setEditSession] = useState('2026-27');
  const [editBoard, setEditBoard] = useState('CBSE');
  const [editGuardian, setEditGuardian] = useState('');
  const [editMotherName, setEditMotherName] = useState('');
  const [editDob, setEditDob] = useState('');
  const [editGender, setEditGender] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editAdmissionDate, setEditAdmissionDate] = useState('');
  const [editAssignedTeacherUid, setEditAssignedTeacherUid] = useState('');
  const [editDistrict, setEditDistrict] = useState('');
  const [editStateName, setEditStateName] = useState('');
  const [editAdmissionStatus, setEditAdmissionStatus] = useState<AdmissionStatus>('Admitted');
  const [editSaving, setEditSaving] = useState(false);

  // Delete / Archive Student confirmation modal
  const [deleteStudentTarget, setDeleteStudentTarget] = useState<{ id: string; name: string; archived?: boolean } | null>(
    null
  );
  const [deleteStudentBusy, setDeleteStudentBusy] = useState(false);

  // Super-Admin branch transfer modal
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferBranchId, setTransferBranchId] = useState<BranchId>('sobhan');
  const [transferBatchId, setTransferBatchId] = useState('');
  const [transferClassId, setTransferClassId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);

  // Enquiry CRM state
  const [crmFilter, setCrmFilter] = useState<'All' | EnquiryCrmStatus>('All');
  const [crmSearch, setCrmSearch] = useState('');
  const [crmDrafts, setCrmDrafts] = useState<
    Record<string, { status: string; followUpDate: string; followUpNotes: string; assignedToUid: string }>
  >({});
  const [crmBusyId, setCrmBusyId] = useState<string | null>(null);
  const [convertEnquiryTarget, setConvertEnquiryTarget] = useState<EnquiryRecordItem | null>(null);
  const [convertBranchId, setConvertBranchId] = useState<BranchId>('sobhan');
  const [convertClassId, setConvertClassId] = useState('Class 10');
  const [convertBatchId, setConvertBatchId] = useState('Found-A');
  const [deleteEnquiryTarget, setDeleteEnquiryTarget] = useState<EnquiryRecordItem | null>(null);

  // Admissions queue filter & modals
  const [admissionFilter, setAdmissionFilter] = useState<string>('All');
  const [busyAppId, setBusyAppId] = useState<string | null>(null);
  const [rejectModalApp, setRejectModalApp] = useState<AdmissionApplicationItem | null>(null);
  const [rejectReason, setRejectReason] = useState('Document verification incomplete.');

  // Batches & Capacity state
  const [batchModal, setBatchModal] = useState<{
    mode: 'create' | 'edit';
    batchId?: string;
    name: string;
    branchId: BranchId;
    classLevel: string;
    board: string;
    subjects: string[];
    teacherName: string;
    scheduleSummary: string;
    capacity: string;
    published: boolean;
  } | null>(null);
  const [batchSaving, setBatchSaving] = useState(false);
  const [deleteBatchTarget, setDeleteBatchTarget] = useState<BatchRecordItem | null>(null);

  const distinctBatches = useMemo(() => {
    const names = new Set<string>(['Bio-A', 'Bio-B', 'Found-A', 'IGCSE-Global', 'Pending Batch']);
    batches.forEach((b) => names.add(b.name));
    students.forEach((s) => s.batch && names.add(s.batch));
    return Array.from(names);
  }, [batches, students]);

  const distinctClasses = useMemo(() => {
    const cls = new Set<string>(['Class 12', 'Class 11', 'Class 10', 'Class 9', 'Class 8', 'IGCSE 10']);
    students.forEach((s) => s.classLevel && cls.add(s.classLevel));
    batches.forEach((b) => b.classLevel && cls.add(b.classLevel));
    return Array.from(cls);
  }, [batches, students]);

  const filteredStudents = students.filter((s) => {
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.rollNo.toLowerCase().includes(q) ||
      s.guardian.toLowerCase().includes(q) ||
      (s.phone || '').toLowerCase().includes(q) ||
      (s.district || '').toLowerCase().includes(q);
    const matchClass = classFilter === 'All Classes' || s.classLevel === classFilter;
    const matchBatch = batchFilter === 'All Batches' || s.batch === batchFilter;
    return matchSearch && matchClass && matchBatch;
  });

  const selectedStudent = students.find((s) => s.id === selectedId) || filteredStudents[0] || students[0];

  useEffect(() => {
    void fetchAdminTeachers()
      .then((res) => setTeachersList(res.teachers || []))
      .catch(() => {
        // ignore if unavailable
      });
  }, [currentUser?.uid]);

  useEffect(() => {
    if (!selectedStudent) return;
    setSelectedId(selectedStudent.id);
    setEditBranch(
      selectedStudent.branchId ||
        (selectedStudent.branch === 'Allalpatti Branch'
          ? 'allalpatti'
          : selectedStudent.branch === 'Global Online'
          ? 'online-global'
          : 'sobhan')
    );
    setEditClass(selectedStudent.classLevel || 'Class 12');
    setEditBatch(selectedStudent.batch || 'Bio-A');
    setEditRollNo(selectedStudent.rollNo || '');
    setEditSession(selectedStudent.academicSession || '2026-27');
    setEditBoard(selectedStudent.board || 'CBSE');
    setEditGuardian(selectedStudent.guardian || '');
    setEditMotherName(selectedStudent.motherName || '');
    setEditDob(selectedStudent.dob || '');
    setEditGender(selectedStudent.gender || '');
    setEditAddress(selectedStudent.address || '');
    setEditAdmissionDate(selectedStudent.admissionDate || '');
    setEditAssignedTeacherUid(selectedStudent.assignedTeacherUid || '');
    setEditDistrict(selectedStudent.district || '');
    setEditStateName(selectedStudent.state || '');
    setEditAdmissionStatus(selectedStudent.admissionStatus || 'Admitted');
  }, [selectedStudent?.id]);

  const handleToggleIncludeArchived = async (next: boolean) => {
    setIncludeArchived(next);
    await refreshAdminInbox({ includeArchivedStudents: next, includeArchivedBatches: next });
  };

  const handleSelectFeePlan = (planId: string) => {
    setNewFeePlanId(planId);
    const found = feePlans.find((p) => p.planId === planId);
    if (found) {
      setNewFeeAmount(String(found.amount));
    }
  };

  const handleAddStudentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPhone.trim() || !newEmail.trim()) {
      showToast('Enter student full name, registered mobile number, and email address (required for Gmail OTP activation).');
      return;
    }
    setAddBusy(true);
    try {
      const isOnline = newBranchId === 'online-global';
      const res = await createStudent({
        fullName: newName.trim(),
        guardianName: newGuardian.trim() || 'Parent / Guardian',
        motherName: newMotherName.trim() || undefined,
        dob: newDob.trim() || undefined,
        gender: newGender.trim() || undefined,
        address: newAddress.trim() || undefined,
        admissionDate: newAdmissionDate.trim() || undefined,
        assignedTeacherUid: newAssignedTeacherUid || null,
        studentId: newStudentId.trim() || undefined,
        rollNo: newRollNo.trim() || undefined,
        admissionNumber: newAdmissionNumber.trim() || undefined,
        phoneNumber: newPhone.trim(),
        email: newEmail.trim(),
        branchId: newBranchId,
        classId: newClass,
        batchId: newBatch,
        board: newBoard,
        district: isOnline ? undefined : newDistrict.trim() || undefined,
        state: isOnline ? undefined : newState.trim() || undefined,
        city: isOnline ? newCity.trim() || undefined : undefined,
        country: isOnline ? newCountry.trim() || undefined : undefined,
        subjects: newSubjects,
        feePlanId: newFeePlanId || undefined,
        feeAmount: Number(newFeeAmount || 0),
        discountAmount: Number(newDiscountAmount || 0),
        discountReason: newDiscountReason.trim() || undefined,
        paidAmount: Number(newPaidAmount || 0),
      });
      setSelectedId(res.studentId);
      setShowAddModal(false);
      setCredentialReveal({
        studentId: res.studentId,
        admissionNumber: res.admissionNumber,
        fullName: newName.trim(),
        phoneNumber: newPhone.trim(),
        email: newEmail.trim(),
        batchCapacityWarning: res.batchCapacityWarning,
      });
      setNewName('');
      setNewGuardian('');
      setNewMotherName('');
      setNewDob('');
      setNewGender('');
      setNewAddress('');
      setNewAssignedTeacherUid('');
      setNewStudentId('');
      setNewRollNo('');
      setNewAdmissionNumber('');
      setNewPhone('');
      setNewEmail('');
      setNewDiscountAmount('0');
      setNewDiscountReason('');
      setNewPaidAmount('0');
      showToast(`Pre-registered ${res.studentId} (Pending Activation).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create student.');
    } finally {
      setAddBusy(false);
    }
  };

  const handleIssueActivationToken = async (studentId: string, fullName: string) => {
    setActivationTokenBusy(true);
    try {
      const res = await issueStudentActivationTokenApi(studentId);
      setIssuedActivationData({
        studentId: res.studentId,
        fullName,
        resetToken: res.resetToken,
        activationPath: res.activationPath,
        expiresAt: res.expiresAt,
      });
      showToast(`Generated single-use activation link for ${fullName} (${res.studentId}).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to generate activation link.');
    } finally {
      setActivationTokenBusy(false);
    }
  };

  const handleAdminSaveStudent = async (suspendOverride?: 'active' | 'suspended') => {
    if (!selectedStudent) return;
    setEditSaving(true);
    try {
      const targetAccountStatus =
        suspendOverride ||
        (editAdmissionStatus === 'Inactive' || editAdmissionStatus === 'Rejected' ? 'suspended' : 'active');
      const targetAdmissionStatus =
        suspendOverride === 'suspended'
          ? 'Inactive'
          : suspendOverride === 'active'
          ? 'Admitted'
          : editAdmissionStatus;

      const res = await updateAdminStudent(selectedStudent.id, {
        branchId: editBranch,
        classId: editClass,
        batchId: editBatch,
        rollNo: editRollNo.trim() || undefined,
        academicSession: editSession,
        board: editBoard,
        guardianName: editGuardian.trim() || undefined,
        motherName: editMotherName.trim() || undefined,
        dob: editDob.trim() || undefined,
        gender: editGender.trim() || undefined,
        address: editAddress.trim() || undefined,
        admissionDate: editAdmissionDate.trim() || undefined,
        assignedTeacherUid: editAssignedTeacherUid || null,
        district: editDistrict.trim() || undefined,
        state: editStateName.trim() || undefined,
        admissionStatus: targetAdmissionStatus,
        accountStatus: targetAccountStatus,
      });
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
      showToast(
        res.batchCapacityWarning
          ? `Saved ${selectedStudent.name}. Notice: ${res.batchCapacityWarning}`
          : `Updated ${selectedStudent.name} (${selectedStudent.id}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update student on server.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmDeleteStudent = async (hardDelete: boolean) => {
    if (!deleteStudentTarget) return;
    setDeleteStudentBusy(true);
    try {
      await deleteAdminStudentApi(deleteStudentTarget.id, hardDelete);
      showToast(
        hardDelete
          ? `Permanently deleted ${deleteStudentTarget.name}.`
          : `Archived ${deleteStudentTarget.name} and revoked active sessions.`
      );
      setDeleteStudentTarget(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove student.');
    } finally {
      setDeleteStudentBusy(false);
    }
  };

  // CRM Helpers
  const filteredEnquiries = enquiries.filter((enq) => {
    const matchStatus = crmFilter === 'All' || enq.admissionStatus === crmFilter;
    const q = crmSearch.trim().toLowerCase();
    const matchSearch =
      !q ||
      enq.studentName.toLowerCase().includes(q) ||
      (enq.guardianName || '').toLowerCase().includes(q) ||
      enq.phone.toLowerCase().includes(q) ||
      enq.program.toLowerCase().includes(q);
    return matchStatus && matchSearch;
  });

  const getCrmDraft = (enq: EnquiryRecordItem) =>
    crmDrafts[enq.enquiryId] || {
      status: enq.admissionStatus || 'New',
      followUpDate: enq.followUpDate || '',
      followUpNotes: enq.followUpNotes || '',
      assignedToUid: enq.assignedToUid || '',
    };

  const handleSaveCrmEnquiry = async (enq: EnquiryRecordItem) => {
    const draft = getCrmDraft(enq);
    setCrmBusyId(enq.enquiryId);
    try {
      await updateAdminEnquiryApi(enq.enquiryId, {
        admissionStatus: draft.status,
        followUpDate: draft.followUpDate || null,
        followUpNotes: draft.followUpNotes || null,
        assignedToUid: draft.assignedToUid || null,
      });
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
      showToast(`Saved CRM follow-up for ${enq.studentName}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update enquiry.');
    } finally {
      setCrmBusyId(null);
    }
  };

  const handleExportStudentsCsv = () => {
    downloadCsvFile(
      `eri-students-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'studentId', label: 'Student ID' },
        { key: 'admissionNo', label: 'Admission No' },
        { key: 'name', label: 'Full Name' },
        { key: 'classLevel', label: 'Class' },
        { key: 'batch', label: 'Batch' },
        { key: 'branch', label: 'Branch' },
        { key: 'board', label: 'Board' },
        { key: 'guardian', label: 'Guardian' },
        { key: 'motherName', label: 'Mother Name' },
        { key: 'dob', label: 'DOB' },
        { key: 'gender', label: 'Gender' },
        { key: 'phone', label: 'Phone' },
        { key: 'email', label: 'Email' },
        { key: 'address', label: 'Address' },
        { key: 'admissionDate', label: 'Admission Date' },
        { key: 'admissionStatus', label: 'Admission Status' },
        { key: 'feeAmount', label: 'Fee Amount' },
        { key: 'feePaid', label: 'Fee Paid' },
        { key: 'feeDue', label: 'Fee Due' },
        { key: 'feeStatus', label: 'Fee Status' },
      ],
      filteredStudents.map((s) => ({
        studentId: s.id,
        admissionNo: s.admissionNumber || '',
        name: s.name,
        classLevel: s.classLevel,
        batch: s.batch,
        branch: s.branch,
        board: s.board || s.curriculum || '',
        guardian: s.guardian,
        motherName: s.motherName || '',
        dob: s.dob || '',
        gender: s.gender || '',
        phone: s.phone,
        email: s.email || '',
        address: s.address || [s.district, s.state, s.city, s.country].filter(Boolean).join(', '),
        admissionDate: s.admissionDate || '',
        admissionStatus: s.admissionStatus || 'Admitted',
        feeAmount: s.feeAmount,
        feePaid: s.feePaid,
        feeDue: s.feeDue,
        feeStatus: s.feeStatus,
      }))
    );
    showToast(`Exported ${filteredStudents.length} student record(s) to CSV.`);
  };

  const handleExportEnquiriesCsv = () => {
    downloadCsvFile(
      `eri-enquiries-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'enquiryId', label: 'Enquiry ID' },
        { key: 'studentName', label: 'Student Name' },
        { key: 'guardianName', label: 'Guardian' },
        { key: 'phone', label: 'Phone' },
        { key: 'email', label: 'Email' },
        { key: 'program', label: 'Program' },
        { key: 'board', label: 'Board' },
        { key: 'branchName', label: 'Branch' },
        { key: 'studyMode', label: 'Mode' },
        { key: 'admissionStatus', label: 'Status' },
        { key: 'followUpDate', label: 'Follow-up Date' },
        { key: 'assignedCounsellor', label: 'Assigned Counsellor' },
        { key: 'notes', label: 'Notes' },
        { key: 'createdAt', label: 'Created At' },
      ],
      filteredEnquiries.map((enq) => ({
        enquiryId: enq.enquiryId,
        studentName: enq.studentName,
        guardianName: enq.guardianName || '',
        phone: enq.phone,
        email: enq.email || '',
        program: enq.program,
        board: enq.board || '',
        branchName: enq.branchName,
        studyMode: enq.studyMode,
        admissionStatus: enq.admissionStatus,
        followUpDate: enq.followUpDate || '',
        assignedCounsellor:
          teachersList.find((t) => t.uid === enq.assignedToUid)?.displayName || enq.assignedToUid || '',
        notes: enq.followUpNotes || '',
        createdAt: enq.createdAt,
      }))
    );
    showToast(`Exported ${filteredEnquiries.length} enquiry record(s) to CSV.`);
  };

  const handleConfirmConvertEnquiry = async () => {
    if (!convertEnquiryTarget) return;
    setCrmBusyId(convertEnquiryTarget.enquiryId);
    try {
      const res = await convertAdminEnquiryApi(convertEnquiryTarget.enquiryId, {
        branchId: convertBranchId,
        classId: convertClassId,
        batchId: convertBatchId,
        board: convertEnquiryTarget.board || undefined,
      });
      setConvertEnquiryTarget(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
      showToast(
        res.batchCapacityWarning
          ? `Converted to ${res.studentId}. Warning: ${res.batchCapacityWarning}`
          : `Converted enquiry → Admitted student (${res.studentId}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Conversion failed.');
    } finally {
      setCrmBusyId(null);
    }
  };

  const handleConfirmDeleteEnquiry = async () => {
    if (!deleteEnquiryTarget) return;
    setCrmBusyId(deleteEnquiryTarget.enquiryId);
    try {
      await deleteAdminEnquiryApi(deleteEnquiryTarget.enquiryId);
      setDeleteEnquiryTarget(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
      showToast(`Deleted enquiry ${deleteEnquiryTarget.enquiryId}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete enquiry.');
    } finally {
      setCrmBusyId(null);
    }
  };

  // Admissions Queue handlers
  const filteredAdmissions = admissionApplications.filter(
    (app) => admissionFilter === 'All' || app.admission_status === admissionFilter
  );

  const handleApproveApp = async (app: AdmissionApplicationItem) => {
    setBusyAppId(app.application_id);
    try {
      if (app.admission_status === 'New Enquiry') {
        const res = await convertEnquiryToAdmitted(app.application_id, {
          branchId: app.branch_id,
          classId: app.class_id || 'Class 12',
          batchId: app.batch_id || (app.branch_id === 'online-global' ? 'IGCSE-Global' : 'Bio-A'),
          academicSession: app.academic_session || '2026-27',
        });
        showToast(`Converted enquiry for ${app.full_name} → Admitted (${res.studentId}).`);
      } else {
        const res = await approveAdminAdmission(app.application_id, {
          branchId: app.branch_id,
          classId: app.class_id || 'Class 12',
          batchId: app.batch_id || (app.branch_id === 'online-global' ? 'IGCSE-Global' : 'Bio-A'),
          academicSession: app.academic_session || '2026-27',
        });
        showToast(`Approved admission for ${app.full_name} (${res.studentId}).`);
      }
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyAppId(null);
    }
  };

  const handleConfirmRejectApp = async () => {
    if (!rejectModalApp) return;
    setBusyAppId(rejectModalApp.application_id);
    try {
      await rejectAdminAdmission(rejectModalApp.application_id, rejectReason.trim() || 'Rejected by administrator');
      showToast(`Rejected application for ${rejectModalApp.full_name}.`);
      setRejectModalApp(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Rejection failed.');
    } finally {
      setBusyAppId(null);
    }
  };

  // Batch CRUD handlers
  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchModal) return;
    if (!batchModal.name.trim()) {
      showToast('Batch name is required.');
      return;
    }
    setBatchSaving(true);
    try {
      if (batchModal.mode === 'create') {
        await createBatchApi({
          name: batchModal.name.trim(),
          branchId: batchModal.branchId,
          classLevel: batchModal.classLevel.trim() || 'Class 10',
          board: batchModal.board.trim() || 'CBSE',
          subjects: batchModal.subjects,
          teacherName: batchModal.teacherName.trim() || null,
          scheduleSummary: batchModal.scheduleSummary.trim(),
          capacity: Math.max(1, Number(batchModal.capacity || 40)),
          published: batchModal.published,
        });
        showToast(`Created batch ${batchModal.name.trim()}.`);
      } else if (batchModal.batchId) {
        await updateBatchApi(batchModal.batchId, {
          name: batchModal.name.trim(),
          classLevel: batchModal.classLevel.trim() || 'Class 10',
          board: batchModal.board.trim() || 'CBSE',
          subjects: batchModal.subjects,
          teacherName: batchModal.teacherName.trim() || null,
          scheduleSummary: batchModal.scheduleSummary.trim(),
          capacity: Math.max(1, Number(batchModal.capacity || 40)),
          published: batchModal.published,
        });
        showToast(`Updated batch ${batchModal.name.trim()}.`);
      }
      setBatchModal(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save batch.');
    } finally {
      setBatchSaving(false);
    }
  };

  const handleConfirmDeleteBatch = async (hardDelete: boolean) => {
    if (!deleteBatchTarget) return;
    setBatchSaving(true);
    try {
      await deleteBatchApi(deleteBatchTarget.batchId, hardDelete);
      setDeleteBatchTarget(null);
      await refreshAdminInbox({ includeArchivedStudents: includeArchived, includeArchivedBatches: includeArchived });
      showToast(hardDelete ? `Permanently deleted ${deleteBatchTarget.name}.` : `Archived ${deleteBatchTarget.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete batch.');
    } finally {
      setBatchSaving(false);
    }
  };

  return (
    <AdminLayout
      title="Student, Enquiry CRM & Batch Management"
      subtitle="Full student lifecycle, enquiry pipeline, batch capacity & audit trail"
    >
      {/* Top Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'directory', label: `Enrolled Directory (${students.length})` },
              { id: 'enquiries', label: `Enquiry CRM (${enquiries.length})` },
              { id: 'admissions', label: `Admission Queue (${admissionApplications.length})` },
              { id: 'batches', label: `Batches & Capacity (${batches.length})` },
              { id: 'audit', label: `Audit Trail (${serverAuditLogs.length})` },
            ] as { id: ManagementTab; label: string }[]
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
                activeTab === t.id
                  ? 'bg-light-primary text-light-on-primary shadow-xs'
                  : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary hover:bg-light-surface-container'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg bg-light-surface-container-lowest border border-light-outline-variant text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => void handleToggleIncludeArchived(e.target.checked)}
            />
            <span>Show Archived</span>
          </label>
          {activeTab === 'batches' ? (
            <button
              type="button"
              onClick={() =>
                setBatchModal({
                  mode: 'create',
                  name: '',
                  branchId: defaultBranchId,
                  classLevel: 'Class 10',
                  board: 'CBSE',
                  subjects: ['Science', 'Mathematics'],
                  teacherName: '',
                  scheduleSummary: 'Mon–Sat • 4:00 PM',
                  capacity: '40',
                  published: true,
                })
              }
              className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">add_box</span>
              <span>Create Batch</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">person_add</span>
              <span>Add Student</span>
            </button>
          )}
        </div>
      </div>

      {/* ================================================================
          TAB 1: ENROLLED DIRECTORY + ADMIN EDIT FORM
          ================================================================ */}
      {activeTab === 'directory' && (
        <>
          <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by student name, roll no, guardian, phone, district..."
              className="min-h-[44px] px-3.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs min-w-52 flex-1 max-w-sm"
            />
            <select
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Classes</option>
              {distinctClasses.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={batchFilter}
              onChange={(e) => setBatchFilter(e.target.value)}
              className="min-h-[44px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold"
            >
              <option>All Batches</option>
              {distinctBatches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleExportStudentsCsv}
              className="min-h-[44px] px-3.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold text-light-primary hover:bg-light-surface-container inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">download</span>
              <span>Export CSV</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-8 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 sm:p-5 overflow-x-auto">
              {filteredStudents.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <p className="text-sm font-bold text-light-primary">No students match your filters.</p>
                  <p className="text-xs text-light-on-surface-variant">
                    Use <strong>Add Student</strong> or convert an Enquiry / Admission Application to enroll students.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <th className="py-2.5 pr-3">ID / Roll No</th>
                      <th className="py-2.5 pr-3">Student Name</th>
                      <th className="py-2.5 pr-3">Class / Batch</th>
                      <th className="py-2.5 pr-3">Branch &amp; Board</th>
                      <th className="py-2.5 pr-3">Admission</th>
                      <th className="py-2.5">Fee</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant/40">
                    {filteredStudents.map((s) => {
                      const active = selectedStudent?.id === s.id;
                      return (
                        <tr
                          key={s.id}
                          onClick={() => setSelectedId(s.id)}
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-light-primary-container/35' : 'hover:bg-light-surface-container-low'
                          }`}
                        >
                          <td className="py-3 pr-3 font-mono text-[11px] text-light-secondary font-semibold">
                            {s.rollNo}
                          </td>
                          <td className="py-3 pr-3">
                            <p className="font-bold text-light-primary">
                              {s.name}
                              {s.archived && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px]">
                                  Archived
                                </span>
                              )}
                            </p>
                            <p className="text-[11px] text-light-on-surface-variant">{s.phone || s.email || s.guardian}</p>
                          </td>
                          <td className="py-3 pr-3">
                            {s.classLevel} • {s.batch}
                          </td>
                          <td className="py-3 pr-3 text-light-on-surface-variant">
                            <p>{s.branch}</p>
                            <p className="text-[10px]">{s.board || s.curriculum?.toUpperCase() || 'CBSE'}</p>
                          </td>
                          <td className="py-3 pr-3">
                            <span className="px-2 py-0.5 rounded-full bg-light-surface-container font-label text-[10px] font-semibold text-light-primary">
                              {s.admissionStatus || 'Admitted'}
                            </span>
                            {s.activationStatus === 'pending_activation' && (
                              <span className="mt-1 inline-block px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-label text-[10px] font-semibold">
                                Pending Gmail OTP
                              </span>
                            )}
                          </td>
                          <td className="py-3">
                            <span
                              className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                                s.feeStatus === 'Paid'
                                  ? 'bg-success-container text-on-success-container'
                                  : s.feeStatus === 'Partial'
                                  ? 'bg-warning-container text-on-warning-container'
                                  : 'bg-light-error-container text-light-on-error-container'
                              }`}
                            >
                              {s.feeStatus}
                            </span>
                            {s.feeDue > 0 && (
                              <span className="block font-mono text-[10px] text-light-error mt-0.5">
                                Due ₹{s.feeDue.toLocaleString('en-IN')}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>

            {/* Right Detail & Admin Edit Panel */}
            {selectedStudent && (
              <aside className="lg:col-span-4 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
                <div className="flex items-center gap-3.5 pb-4 border-b border-light-outline-variant/50">
                  <SafeImage
                    src={selectedStudent.avatar || IMAGES.studentAvatar}
                    alt={selectedStudent.name}
                    className="w-14 h-14 rounded-full object-cover border border-light-outline-variant shrink-0"
                    fallbackText={selectedStudent.name.slice(0, 2).toUpperCase()}
                  />
                  <div className="min-w-0">
                    <h2 className="font-title text-base font-bold text-light-primary truncate">
                      {selectedStudent.name}
                    </h2>
                    <p className="font-mono text-xs text-light-secondary">
                      {selectedStudent.rollNo}
                      {selectedStudent.admissionNumber ? ` • ${selectedStudent.admissionNumber}` : ''}
                    </p>
                    <p className="text-xs text-light-on-surface-variant">
                      {selectedStudent.classLevel} • {selectedStudent.batch}
                    </p>
                    {selectedStudent.activationStatus === 'pending_activation' && (
                      <span className="mt-1 inline-block px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-label text-[10px] font-semibold">
                        Pending First-Time Gmail OTP Activation
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-light-on-surface-variant">Branch &amp; Board</span>
                    <span className="font-semibold text-light-primary">
                      {selectedStudent.branch} ({selectedStudent.board || 'CBSE'})
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-light-on-surface-variant">Location</span>
                    <span className="font-semibold text-light-primary text-right">
                      {selectedStudent.city || selectedStudent.country
                        ? [selectedStudent.city, selectedStudent.country].filter(Boolean).join(', ')
                        : [selectedStudent.district, selectedStudent.state].filter(Boolean).join(', ') || 'Darbhanga, Bihar'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-light-on-surface-variant">Parent / Guardian</span>
                    <span className="font-semibold text-light-primary">{selectedStudent.guardian}</span>
                  </div>
                  {selectedStudent.motherName && (
                    <div className="flex justify-between gap-2">
                      <span className="text-light-on-surface-variant">Mother&apos;s Name</span>
                      <span className="font-semibold text-light-primary">{selectedStudent.motherName}</span>
                    </div>
                  )}
                  {(selectedStudent.dob || selectedStudent.gender) && (
                    <div className="flex justify-between gap-2">
                      <span className="text-light-on-surface-variant">DOB / Gender</span>
                      <span className="font-semibold text-light-primary">
                        {[selectedStudent.dob, selectedStudent.gender].filter(Boolean).join(' • ')}
                      </span>
                    </div>
                  )}
                  {selectedStudent.admissionDate && (
                    <div className="flex justify-between gap-2">
                      <span className="text-light-on-surface-variant">Admission Date</span>
                      <span className="font-mono text-light-primary">{selectedStudent.admissionDate}</span>
                    </div>
                  )}
                  {selectedStudent.address && (
                    <div className="flex justify-between gap-2">
                      <span className="text-light-on-surface-variant shrink-0">Address</span>
                      <span className="text-right text-light-primary">{selectedStudent.address}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-light-on-surface-variant">Contact</span>
                    <span className="font-mono text-light-primary">{selectedStudent.phone || selectedStudent.email}</span>
                  </div>
                  {selectedStudent.subjects && selectedStudent.subjects.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {selectedStudent.subjects.map((sub) => (
                        <span
                          key={sub}
                          className="px-2 py-0.5 rounded bg-light-surface-container text-[10px] font-semibold text-light-primary"
                        >
                          {sub}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex justify-between gap-2 pt-1 border-t border-light-outline-variant/40">
                    <span className="text-light-on-surface-variant">Fee Balance Due</span>
                    <span className="font-mono font-bold text-light-primary">
                      ₹{selectedStudent.feeDue.toLocaleString('en-IN')} / ₹{selectedStudent.feeAmount.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                {/* Admin Assignment & Status Controls */}
                <div className="pt-3 border-t border-light-outline-variant/50 space-y-2.5 text-xs">
                  <p className="font-label text-[11px] font-bold text-light-primary uppercase tracking-wider">
                    Assignment &amp; Account Control
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold mb-1">Branch</label>
                      <select
                        value={editBranch}
                        disabled={!isSuperAdmin}
                        onChange={(e) => setEditBranch(e.target.value as BranchId)}
                        className="w-full min-h-[40px] px-2 rounded-lg border border-light-outline-variant bg-light-surface disabled:opacity-70"
                      >
                        <option value="sobhan">Sobhan HQ</option>
                        <option value="allalpatti">Allalpatti</option>
                        <option value="online-global">Online Global</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Admission Status</label>
                      <select
                        value={editAdmissionStatus}
                        onChange={(e) => setEditAdmissionStatus(e.target.value as AdmissionStatus)}
                        className="w-full min-h-[40px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      >
                        <option value="Pending Approval">Pending Approval</option>
                        <option value="Admitted">Admitted</option>
                        <option value="Rejected">Rejected</option>
                        <option value="Inactive">Inactive</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Class</label>
                      <input
                        type="text"
                        value={editClass}
                        onChange={(e) => setEditClass(e.target.value)}
                        className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Batch</label>
                      <select
                        value={distinctBatches.includes(editBatch) ? editBatch : '__custom__'}
                        onChange={(e) => {
                          if (e.target.value !== '__custom__') setEditBatch(e.target.value);
                        }}
                        className="w-full min-h-[40px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      >
                        {distinctBatches.map((b) => {
                          const info = batches.find((x) => x.name === b && x.branchId === editBranch);
                          return (
                            <option key={b} value={b}>
                              {info ? `${b} (${info.enrolledCount}/${info.capacity})` : b}
                            </option>
                          );
                        })}
                        {!distinctBatches.includes(editBatch) && <option value="__custom__">{editBatch}</option>}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Board</label>
                      <input
                        type="text"
                        value={editBoard}
                        onChange={(e) => setEditBoard(e.target.value)}
                        className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Academic Session</label>
                      <input
                        type="text"
                        value={editSession}
                        onChange={(e) => setEditSession(e.target.value)}
                        className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-semibold mb-1">Roll Number / Student Code</label>
                      <input
                        type="text"
                        value={editRollNo}
                        onChange={(e) => setEditRollNo(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold mb-1">Father / Guardian Name</label>
                      <input
                        type="text"
                        value={editGuardian}
                        onChange={(e) => setEditGuardian(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Mother&apos;s Name</label>
                      <input
                        type="text"
                        value={editMotherName}
                        onChange={(e) => setEditMotherName(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Date of Birth</label>
                      <input
                        type="date"
                        value={editDob}
                        onChange={(e) => setEditDob(e.target.value)}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Gender</label>
                      <select
                        value={editGender}
                        onChange={(e) => setEditGender(e.target.value)}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      >
                        <option value="">Select</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Admission Date</label>
                      <input
                        type="date"
                        value={editAdmissionDate}
                        onChange={(e) => setEditAdmissionDate(e.target.value)}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Assigned Faculty</label>
                      <select
                        value={editAssignedTeacherUid}
                        onChange={(e) => setEditAssignedTeacherUid(e.target.value)}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-light-surface"
                      >
                        <option value="">Unassigned</option>
                        {teachersList.map((t) => (
                          <option key={t.uid} value={t.uid}>
                            {t.displayName} ({t.subject || t.branchId})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Residential Address</label>
                    <input
                      type="text"
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      placeholder="Street, Locality, City, PIN"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={editSaving}
                      onClick={() => void handleAdminSaveStudent()}
                      className="min-h-[40px] rounded-lg bg-light-secondary text-light-on-secondary font-label font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {editSaving ? 'Saving...' : 'Save Changes'}
                    </button>
                    <button
                      type="button"
                      disabled={editSaving}
                      onClick={() =>
                        void handleAdminSaveStudent(
                          selectedStudent.accountStatus === 'suspended' ? 'active' : 'suspended'
                        )
                      }
                      className="min-h-[40px] rounded-lg border border-amber-500/60 text-amber-800 font-label font-semibold hover:bg-amber-50 cursor-pointer disabled:opacity-60"
                    >
                      {selectedStudent.accountStatus === 'suspended' ? 'Reactivate' : 'Deactivate'}
                    </button>
                  </div>
                  {selectedStudent.accountStatus !== 'suspended' && (
                    <button
                      type="button"
                      disabled={activationTokenBusy}
                      onClick={() => void handleIssueActivationToken(selectedStudent.id, selectedStudent.name)}
                      className="w-full min-h-[38px] rounded-lg border border-light-primary/60 text-light-primary font-label font-semibold hover:bg-light-primary-container/25 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <span className="material-symbols-outlined text-base">key</span>
                      <span>
                        {activationTokenBusy ? 'Generating Link...' : 'Generate One-Time Activation Link'}
                      </span>
                    </button>
                  )}
                  {isSuperAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setTransferBranchId(editBranch);
                        setTransferBatchId(selectedStudent.batch || '');
                        setTransferClassId(selectedStudent.classLevel || '');
                        setTransferReason('');
                        setTransferModalOpen(true);
                      }}
                      className="w-full min-h-[38px] rounded-lg border border-light-secondary/60 text-light-secondary font-label font-semibold hover:bg-light-primary-container/25 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-base">swap_horiz</span>
                      <span>Transfer Branch (Super Admin)</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDeleteStudentTarget({
                        id: selectedStudent.id,
                        name: selectedStudent.name,
                        archived: selectedStudent.archived,
                      })
                    }
                    className="w-full min-h-[38px] rounded-lg border border-light-error/50 text-light-error font-label font-semibold hover:bg-light-error-container/30 cursor-pointer"
                  >
                    Archive / Delete Student
                  </button>
                </div>

                <div className="pt-2 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setPrintStudent(selectedStudent)}
                    className="w-full min-h-[40px] rounded-lg border border-light-primary/40 text-light-primary font-label text-xs font-semibold hover:bg-light-primary-container/25 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-base">print</span>
                    <span>Print Admission Form</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('admin-fees')}
                    className="w-full min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold hover:bg-light-secondary cursor-pointer"
                  >
                    Open Fee Ledger &amp; Receipt
                  </button>
                  <button
                    type="button"
                    disabled={waBusy || !selectedStudent.phone}
                    onClick={async () => {
                      setWaBusy(true);
                      try {
                        await dispatchWhatsAppMessage({
                          toPhone: selectedStudent.phone,
                          message: `Education Revolution Institute Update for ${selectedStudent.name} (${selectedStudent.rollNo}): Fee status ${selectedStudent.feeStatus}, Balance due ₹${selectedStudent.feeDue}.`,
                        });
                        showToast(`WhatsApp update sent to ${selectedStudent.guardian} (${selectedStudent.phone}).`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : 'WhatsApp dispatch failed.');
                      } finally {
                        setWaBusy(false);
                      }
                    }}
                    className="w-full min-h-[40px] rounded-lg border border-light-outline-variant font-label text-xs font-semibold text-light-primary hover:bg-light-surface-container disabled:opacity-60 cursor-pointer"
                  >
                    {waBusy ? 'Sending WhatsApp...' : 'Send Parent WhatsApp Update'}
                  </button>
                </div>
              </aside>
            )}
          </div>
        </>
      )}

      {/* ================================================================
          TAB 2: ENQUIRY CRM PIPELINE
          ================================================================ */}
      {activeTab === 'enquiries' && (
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-title text-base font-bold text-light-primary">Enquiry &amp; Lead CRM</h2>
              <p className="text-xs text-light-on-surface-variant">
                Track follow-up dates, counselling notes, duplicate leads, and convert enquiries into enrolled students.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={crmSearch}
                onChange={(e) => setCrmSearch(e.target.value)}
                placeholder="Search name, phone, program..."
                className="min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs min-w-52"
              />
              <button
                type="button"
                onClick={handleExportEnquiriesCsv}
                className="min-h-[40px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs font-semibold text-light-primary hover:bg-light-surface-container inline-flex items-center gap-1 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">download</span>
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {CRM_STATUSES.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setCrmFilter(st)}
                className={`px-3 min-h-[34px] rounded-full font-label text-xs font-semibold cursor-pointer ${
                  crmFilter === st
                    ? 'bg-light-primary text-light-on-primary'
                    : 'bg-light-surface-container text-light-on-surface-variant'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {filteredEnquiries.length === 0 ? (
            <p className="text-xs text-light-on-surface-variant py-8 text-center">
              No enquiries found for this filter.
            </p>
          ) : (
            <div className="space-y-3">
              {filteredEnquiries.map((enq) => {
                const draft = getCrmDraft(enq);
                const busy = crmBusyId === enq.enquiryId;
                const locationText =
                  enq.city || enq.country
                    ? [enq.city, enq.country].filter(Boolean).join(', ')
                    : [enq.district, enq.state].filter(Boolean).join(', ');
                return (
                  <article
                    key={enq.enquiryId}
                    className="rounded-xl border border-light-outline-variant/70 bg-light-surface p-4 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-title text-sm font-bold text-light-primary">{enq.studentName}</h3>
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-light-surface-container text-light-secondary">
                            {enq.enquiryId}
                          </span>
                          {enq.duplicateDetected && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px]">
                              Duplicate Contact Lead
                            </span>
                          )}
                          {enq.convertedStudentId && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                              Converted → {enq.convertedStudentId}
                            </span>
                          )}
                        </div>
                        <p className="text-light-on-surface-variant">
                          <strong>{enq.program}</strong> • {enq.board || 'CBSE'} • {enq.branchName} ({enq.studyMode})
                        </p>
                        <p className="text-[11px] text-light-on-surface-variant">
                          Phone: <span className="font-mono font-semibold text-light-primary">{enq.phone}</span>
                          {enq.guardianName ? ` • Guardian: ${enq.guardianName}` : ''}
                          {locationText ? ` • Location: ${locationText}` : ''}
                        </p>
                        {enq.subjects.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {enq.subjects.map((sub) => (
                              <span
                                key={sub}
                                className="px-2 py-0.5 rounded bg-white border border-light-outline-variant/60 text-[10px] font-semibold"
                              >
                                {sub}
                              </span>
                            ))}
                          </div>
                        )}
                        {enq.message && <p className="italic text-[11px] text-slate-600">“{enq.message}”</p>}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <a
                          href={`tel:${enq.phone.replace(/[^\d+]/g, '')}`}
                          className="px-2.5 min-h-[34px] rounded-lg border border-light-outline-variant bg-white text-light-primary font-semibold inline-flex items-center gap-1 hover:bg-light-surface-container"
                        >
                          <span className="material-symbols-outlined text-sm">call</span>
                          <span>Call</span>
                        </a>
                        <a
                          href={`https://wa.me/${sanitizePhoneForWa(enq.phone)}?text=${encodeURIComponent(
                            `Hello ${enq.studentName}, greetings from Education Revolution Institute (${enq.branchName}) regarding your enquiry for ${enq.program}.`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 min-h-[34px] rounded-lg bg-emerald-700 text-white font-semibold inline-flex items-center gap-1 hover:bg-emerald-800"
                        >
                          <span className="material-symbols-outlined text-sm">chat</span>
                          <span>WhatsApp</span>
                        </a>
                        {!enq.convertedStudentId && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConvertEnquiryTarget(enq);
                              setConvertBranchId(enq.branchId || 'sobhan');
                              setConvertClassId(enq.program.includes('12') ? 'Class 12' : 'Class 10');
                              setConvertBatchId(enq.branchId === 'online-global' ? 'IGCSE-Global' : 'Found-A');
                            }}
                            className="px-3 min-h-[34px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Convert → Admitted
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setDeleteEnquiryTarget(enq)}
                          className="px-2.5 min-h-[34px] rounded-lg border border-light-error/50 text-light-error font-semibold hover:bg-light-error-container/30 cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    {/* Inline CRM Update Row */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2 border-t border-light-outline-variant/50">
                      <select
                        value={draft.status}
                        onChange={(e) =>
                          setCrmDrafts((prev) => ({
                            ...prev,
                            [enq.enquiryId]: { ...draft, status: e.target.value },
                          }))
                        }
                        className="md:col-span-3 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white font-semibold"
                      >
                        <option value="New">New</option>
                        <option value="New Enquiry">New Enquiry</option>
                        <option value="Contacted">Contacted</option>
                        <option value="Follow-up">Follow-up</option>
                        <option value="Admission confirmed">Admission confirmed</option>
                        <option value="Not interested">Not interested</option>
                        <option value="Rejected">Rejected</option>
                      </select>
                      <input
                        type="date"
                        value={draft.followUpDate}
                        onChange={(e) =>
                          setCrmDrafts((prev) => ({
                            ...prev,
                            [enq.enquiryId]: { ...draft, followUpDate: e.target.value },
                          }))
                        }
                        aria-label="Follow-up Date"
                        className="md:col-span-2 min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white"
                      />
                      <select
                        value={draft.assignedToUid}
                        onChange={(e) =>
                          setCrmDrafts((prev) => ({
                            ...prev,
                            [enq.enquiryId]: { ...draft, assignedToUid: e.target.value },
                          }))
                        }
                        aria-label="Assigned Counsellor"
                        className="md:col-span-2 min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-white"
                      >
                        <option value="">Unassigned Counsellor</option>
                        {teachersList.map((t) => (
                          <option key={t.uid} value={t.uid}>
                            {t.displayName}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={draft.followUpNotes}
                        onChange={(e) =>
                          setCrmDrafts((prev) => ({
                            ...prev,
                            [enq.enquiryId]: { ...draft, followUpNotes: e.target.value },
                          }))
                        }
                        placeholder="Follow-up notes (counselling feedback, callback time...)"
                        className="md:col-span-3 min-h-[38px] px-3 rounded-lg border border-light-outline-variant bg-white"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveCrmEnquiry(enq)}
                        className="md:col-span-2 min-h-[38px] rounded-lg bg-light-secondary text-light-on-secondary font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {busy ? 'Saving...' : 'Save CRM'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================================================================
          TAB 3: ADMISSION APPLICATIONS QUEUE
          ================================================================ */}
      {activeTab === 'admissions' && (
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-title text-base font-bold text-light-primary">
              Admission Applications &amp; Website Registrations
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {['All', 'New Enquiry', 'Pending Approval', 'Admitted', 'Rejected', 'Inactive'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setAdmissionFilter(st)}
                  className={`px-3 min-h-[36px] rounded-full font-label text-xs font-semibold cursor-pointer ${
                    admissionFilter === st
                      ? 'bg-light-primary text-light-on-primary'
                      : 'bg-light-surface-container text-light-on-surface-variant'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {filteredAdmissions.length === 0 ? (
            <p className="text-xs text-light-on-surface-variant py-6 text-center">
              No admission records match this status filter.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                    <th className="py-2.5 pr-3">Applicant</th>
                    <th className="py-2.5 pr-3">Contact</th>
                    <th className="py-2.5 pr-3">Track / Class</th>
                    <th className="py-2.5 pr-3">Branch</th>
                    <th className="py-2.5 pr-3">Status</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant/40">
                  {filteredAdmissions.map((app) => (
                    <tr key={app.application_id} className="hover:bg-light-surface-container-low/50">
                      <td className="py-3 pr-3">
                        <p className="font-bold text-light-primary">{app.full_name}</p>
                        <p className="font-mono text-[10px] text-light-on-surface-variant">
                          {app.student_id || app.application_id}
                        </p>
                      </td>
                      <td className="py-3 pr-3 font-mono text-[11px]">
                        {app.phone_e164 || app.email || '—'}
                      </td>
                      <td className="py-3 pr-3">
                        <p>{app.class_id}</p>
                        <p className="text-[11px] text-light-on-surface-variant">{app.subject}</p>
                      </td>
                      <td className="py-3 pr-3">{app.branch_id}</td>
                      <td className="py-3 pr-3">
                        <span className="px-2 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-[10px] font-semibold">
                          {app.admission_status}
                        </span>
                      </td>
                      <td className="py-3 text-right space-x-2">
                        {app.admission_status !== 'Admitted' && (
                          <button
                            type="button"
                            disabled={busyAppId === app.application_id}
                            onClick={() => void handleApproveApp(app)}
                            className="px-2.5 min-h-[34px] rounded bg-light-primary text-light-on-primary font-label font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {app.admission_status === 'New Enquiry' ? 'Convert → Admitted' : 'Approve'}
                          </button>
                        )}
                        {app.admission_status !== 'Rejected' && app.admission_status !== 'Admitted' && (
                          <button
                            type="button"
                            disabled={busyAppId === app.application_id}
                            onClick={() => {
                              setRejectModalApp(app);
                              setRejectReason('Seat/document verification incomplete.');
                            }}
                            className="px-2.5 min-h-[34px] rounded border border-light-error/50 text-light-error font-label font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Reject
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ================================================================
          TAB 4: BATCHES & LIVE SEAT CAPACITY
          ================================================================ */}
      {activeTab === 'batches' && (
        <section className="space-y-4">
          {batches.length === 0 ? (
            <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-8 text-center text-xs text-light-on-surface-variant">
              No batches configured yet. Click <strong>Create Batch</strong> to define capacity and schedule.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {batches.map((b) => {
                const pct = Math.min(100, Math.round((b.enrolledCount / Math.max(1, b.capacity)) * 100));
                return (
                  <article
                    key={b.batchId}
                    className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 text-xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-title text-base font-bold text-light-primary">{b.name}</h3>
                          <p className="text-light-on-surface-variant">
                            {b.classLevel} • {b.board} • {b.branchId}
                          </p>
                        </div>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            b.isFull
                              ? 'bg-light-error-container text-light-on-error-container'
                              : 'bg-success-container text-on-success-container'
                          }`}
                        >
                          {b.isFull ? 'Batch Full' : `${b.seatsRemaining} seats left`}
                        </span>
                      </div>

                      {b.teacherName && (
                        <p className="text-light-primary font-semibold">Faculty: {b.teacherName}</p>
                      )}
                      {b.scheduleSummary && (
                        <p className="text-light-on-surface-variant">Schedule: {b.scheduleSummary}</p>
                      )}
                      {b.subjects.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {b.subjects.map((sub) => (
                            <span
                              key={sub}
                              className="px-2 py-0.5 rounded bg-light-surface-container text-[10px] font-semibold"
                            >
                              {sub}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="space-y-1 pt-2">
                        <div className="flex justify-between font-mono text-[11px]">
                          <span>Enrolled: {b.enrolledCount}</span>
                          <span>Capacity: {b.capacity}</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-light-surface-container overflow-hidden">
                          <div
                            className={`h-full transition-all ${b.isFull ? 'bg-light-error' : 'bg-light-primary'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-light-outline-variant/40">
                      <button
                        type="button"
                        onClick={() =>
                          setBatchModal({
                            mode: 'edit',
                            batchId: b.batchId,
                            name: b.name,
                            branchId: b.branchId,
                            classLevel: b.classLevel,
                            board: b.board,
                            subjects: b.subjects,
                            teacherName: b.teacherName || '',
                            scheduleSummary: b.scheduleSummary || '',
                            capacity: String(b.capacity),
                            published: b.published,
                          })
                        }
                        className="flex-1 min-h-[36px] rounded-lg border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                      >
                        Edit Batch
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteBatchTarget(b)}
                        className="px-3 min-h-[36px] rounded-lg border border-light-error/50 text-light-error font-semibold hover:bg-light-error-container/30 cursor-pointer"
                      >
                        Archive / Delete
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================================================================
          TAB 5: SERVER AUDIT LOGS
          ================================================================ */}
      {activeTab === 'audit' && (
        <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4 sm:p-5 space-y-3 overflow-x-auto">
          <h2 className="font-title text-base font-bold text-light-primary">
            Security &amp; Admission Audit Trail
          </h2>
          {serverAuditLogs.length === 0 ? (
            <p className="text-xs text-light-on-surface-variant py-6 text-center">No audit events recorded yet.</p>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Target</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant/40">
                {serverAuditLogs.map((log) => (
                  <tr key={log.log_id}>
                    <td className="py-2.5 pr-3 font-mono text-[11px] whitespace-nowrap">
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 font-mono font-bold text-light-primary">{log.action}</td>
                    <td className="py-2.5 pr-3">
                      {log.actor_role} ({log.actor_uid})
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px]">{log.target_path}</td>
                    <td className="py-2.5 text-light-on-surface-variant">{log.details || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {/* ================================================================
          MODALS
          ================================================================ */}

      {/* 1. Manual Student Onboarding Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg text-light-primary">Pre-Register &amp; Enroll Student</h3>
                <p className="text-xs text-light-on-surface-variant">
                  Zero-password-visibility policy: students activate their own personal password via a 6-digit Gmail OTP on first sign-in.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <form onSubmit={(e) => void handleAddStudentSubmit(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Full Student Name *</label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Ishaan Verma"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Father / Guardian Name</label>
                  <input
                    type="text"
                    value={newGuardian}
                    onChange={(e) => setNewGuardian(e.target.value)}
                    placeholder="Father / Guardian name"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Mother&apos;s Name</label>
                  <input
                    type="text"
                    value={newMotherName}
                    onChange={(e) => setNewMotherName(e.target.value)}
                    placeholder="Mother name"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Date of Birth</label>
                  <input
                    type="date"
                    value={newDob}
                    onChange={(e) => setNewDob(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Gender</label>
                  <select
                    value={newGender}
                    onChange={(e) => setNewGender(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="">Select</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Admission Date</label>
                  <input
                    type="date"
                    value={newAdmissionDate}
                    onChange={(e) => setNewAdmissionDate(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Mobile Number (+91 / Login ID) *</label>
                  <input
                    type="tel"
                    required
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="+91 98352..."
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Email / Gmail Address (for OTP) *</label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="student@gmail.com"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Assigned Faculty Mentor</label>
                  <select
                    value={newAssignedTeacherUid}
                    onChange={(e) => setNewAssignedTeacherUid(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="">Branch Faculty (Auto)</option>
                    {teachersList.map((t) => (
                      <option key={t.uid} value={t.uid}>
                        {t.displayName} ({t.subject || t.branchId})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Admission Number (Auto if blank)</label>
                  <input
                    type="text"
                    value={newAdmissionNumber}
                    onChange={(e) => setNewAdmissionNumber(e.target.value)}
                    placeholder="ERI-ADM-2026-0142"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Custom Student ID (Auto if blank)</label>
                  <input
                    type="text"
                    value={newStudentId}
                    onChange={(e) => setNewStudentId(e.target.value)}
                    placeholder="ERI-2026-0142"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Roll Number (Optional)</label>
                  <input
                    type="text"
                    value={newRollNo}
                    onChange={(e) => setNewRollNo(e.target.value)}
                    placeholder="Defaults to Admission / Student ID"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold mb-1">Full Residential Address</label>
                  <input
                    type="text"
                    value={newAddress}
                    onChange={(e) => setNewAddress(e.target.value)}
                    placeholder="House No, Street, Locality, PIN Code"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Branch</label>
                  <select
                    value={newBranchId}
                    disabled={!isSuperAdmin}
                    onChange={(e) => setNewBranchId(e.target.value as BranchId)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="sobhan">Sobhan Branch (HQ)</option>
                    <option value="allalpatti">Allalpatti Branch</option>
                    <option value="online-global">Global Online</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Board</label>
                  <select
                    value={newBoard}
                    onChange={(e) => setNewBoard(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="CBSE">CBSE</option>
                    <option value="ICSE">ICSE</option>
                    <option value="IGCSE">IGCSE / International</option>
                    <option value="Bihar Board">Bihar Board</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Class</label>
                  <select
                    value={newClass}
                    onChange={(e) => setNewClass(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    {distinctClasses.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Batch (Live Capacity)</label>
                  <select
                    value={newBatch}
                    onChange={(e) => setNewBatch(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    {distinctBatches.map((b) => {
                      const info = batches.find((x) => x.name === b && x.branchId === newBranchId);
                      return (
                        <option key={b} value={b}>
                          {info ? `${b} (${info.enrolledCount}/${info.capacity}${info.isFull ? ' FULL' : ''})` : b}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              {newBranchId === 'online-global' ? (
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={newCity}
                    onChange={(e) => setNewCity(e.target.value)}
                    placeholder="City (e.g., Dubai)"
                    className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant"
                  />
                  <input
                    type="text"
                    value={newCountry}
                    onChange={(e) => setNewCountry(e.target.value)}
                    placeholder="Country (e.g., UAE)"
                    className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={newDistrict}
                    onChange={(e) => setNewDistrict(e.target.value)}
                    placeholder="District (Darbhanga)"
                    className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant"
                  />
                  <input
                    type="text"
                    value={newState}
                    onChange={(e) => setNewState(e.target.value)}
                    placeholder="State (Bihar)"
                    className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold mb-1">Enrolled Subjects</label>
                <div className="flex flex-wrap gap-1.5">
                  {SUBJECT_OPTIONS.map((subj) => {
                    const active = newSubjects.includes(subj);
                    return (
                      <button
                        key={subj}
                        type="button"
                        onClick={() =>
                          setNewSubjects((prev) =>
                            prev.includes(subj) ? prev.filter((x) => x !== subj) : [...prev, subj]
                          )
                        }
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer ${
                          active
                            ? 'bg-light-primary text-light-on-primary border-light-primary'
                            : 'bg-light-surface border-light-outline-variant'
                        }`}
                      >
                        {subj}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl bg-light-surface p-3 border border-light-outline-variant/60 space-y-2.5">
                <p className="font-bold text-light-primary">Initial Fee Plan &amp; Discount (Optional)</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={newFeePlanId}
                    onChange={(e) => handleSelectFeePlan(e.target.value)}
                    className="min-h-[38px] px-2 rounded-lg border border-light-outline-variant bg-white"
                  >
                    <option value="">Custom Fee Amount</option>
                    {feePlans
                      .filter((p) => p.active)
                      .map((p) => (
                        <option key={p.planId} value={p.planId}>
                          {p.name} (₹{p.amount})
                        </option>
                      ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    value={newFeeAmount}
                    onChange={(e) => setNewFeeAmount(e.target.value)}
                    placeholder="Base Fee ₹"
                    className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white"
                  />
                  <input
                    type="number"
                    min={0}
                    value={newDiscountAmount}
                    onChange={(e) => setNewDiscountAmount(e.target.value)}
                    placeholder="Discount ₹"
                    className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    value={newPaidAmount}
                    onChange={(e) => setNewPaidAmount(e.target.value)}
                    placeholder="Initial Paid Today ₹"
                    className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white"
                  />
                  <input
                    type="text"
                    value={newDiscountReason}
                    onChange={(e) => setNewDiscountReason(e.target.value)}
                    placeholder="Discount Reason (if any)"
                    className="min-h-[38px] px-2.5 rounded-lg border border-light-outline-variant bg-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addBusy}
                  className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer disabled:opacity-60"
                >
                  {addBusy ? 'Enrolling...' : 'Create Account & Enroll'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Student Pre-Registration Confirmation Modal (Zero Password Visibility) */}
      {credentialReveal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg text-light-primary">
              Student Pre-Registered — Pending Gmail OTP Activation
            </h3>
            <p className="text-xs text-light-on-surface-variant">
              <strong>{credentialReveal.fullName}</strong> has been enrolled. In accordance with ERI strict password
              privacy, no password was generated by administration. Ask the student to open{' '}
              <span className="font-mono font-semibold text-light-primary">Portal → Activate Account</span> and verify
              their 6-digit Gmail OTP to set their own personal password.
            </p>
            <div className="rounded-xl bg-light-surface p-4 border border-light-outline-variant space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-light-on-surface-variant">Student ID</span>
                <span className="font-mono font-bold text-light-primary">{credentialReveal.studentId}</span>
              </div>
              {credentialReveal.admissionNumber && (
                <div className="flex justify-between">
                  <span className="text-light-on-surface-variant">Admission Number</span>
                  <span className="font-mono font-bold text-light-primary">{credentialReveal.admissionNumber}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-light-on-surface-variant">Login Mobile</span>
                <span className="font-mono font-semibold text-light-primary">{credentialReveal.phoneNumber}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-light-on-surface-variant">OTP Email</span>
                <span className="font-mono font-semibold text-light-primary">{credentialReveal.email}</span>
              </div>
            </div>
            {credentialReveal.batchCapacityWarning && (
              <div className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-2 text-xs text-amber-900">
                Capacity Notice: {credentialReveal.batchCapacityWarning}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={activationTokenBusy}
                onClick={() => void handleIssueActivationToken(credentialReveal.studentId, credentialReveal.fullName)}
                className="px-3.5 min-h-[40px] rounded-lg border border-light-secondary text-light-secondary text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {activationTokenBusy ? 'Generating...' : 'Generate One-Time Activation Link'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      `ERI Student Portal Activation | Student ID: ${credentialReveal.studentId}${
                        credentialReveal.admissionNumber ? ` | Admission No: ${credentialReveal.admissionNumber}` : ''
                      } | Login Mobile: ${credentialReveal.phoneNumber} | Open /#/login -> Activate Account using 6-digit OTP sent to ${credentialReveal.email}`
                    );
                    showToast('Copied activation instructions.');
                  } catch {
                    showToast('Copy failed — please share activation instructions manually.');
                  }
                }}
                className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Copy Instructions
              </button>
              <button
                type="button"
                onClick={() => setCredentialReveal(null)}
                className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2B. One-Time Student Activation / Password Setup Link Modal */}
      {issuedActivationData && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">
              One-Time Activation Link — {issuedActivationData.fullName}
            </h3>
            <p className="text-light-on-surface-variant">
              Share this single-use link or token directly with the student ({issuedActivationData.studentId}). It expires
              in 30 minutes and lets them set their own private password without any administrator seeing it.
            </p>
            <div className="rounded-xl bg-light-surface p-3 border border-light-outline-variant space-y-2">
              <div>
                <span className="text-[10px] uppercase text-light-on-surface-variant block">Single-Use Activation URL</span>
                <p className="font-mono text-[11px] text-light-primary break-all select-all">
                  {typeof window !== 'undefined'
                    ? `${window.location.origin}${issuedActivationData.activationPath}`
                    : issuedActivationData.activationPath}
                </p>
              </div>
              <div>
                <span className="text-[10px] uppercase text-light-on-surface-variant block">Raw Single-Use Token</span>
                <p className="font-mono text-[11px] font-bold text-light-secondary break-all select-all">
                  {issuedActivationData.resetToken}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  const fullUrl =
                    typeof window !== 'undefined'
                      ? `${window.location.origin}${issuedActivationData.activationPath}`
                      : issuedActivationData.activationPath;
                  try {
                    await navigator.clipboard.writeText(fullUrl);
                    showToast('Copied one-time activation link.');
                  } catch {
                    showToast('Copy failed — copy the link manually.');
                  }
                }}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Copy Link
              </button>
              <button
                type="button"
                onClick={() => setIssuedActivationData(null)}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Archive / Delete Student Modal */}
      {deleteStudentTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl">
            <h3 className="font-display text-base text-light-primary">
              Archive or Delete — {deleteStudentTarget.name}
            </h3>
            <p className="text-xs text-light-on-surface-variant">
              Archiving hides the scholar from active rosters and revokes active sessions while preserving fee receipts and
              exam records. Super Admins may also permanently purge the record.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deleteStudentBusy}
                onClick={() => setDeleteStudentTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteStudentBusy}
                onClick={() => void handleConfirmDeleteStudent(false)}
                className="px-4 min-h-[38px] rounded-lg bg-amber-600 text-white text-xs font-semibold cursor-pointer"
              >
                Archive Student
              </button>
              {isSuperAdmin && (
                <button
                  type="button"
                  disabled={deleteStudentBusy}
                  onClick={() => void handleConfirmDeleteStudent(true)}
                  className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error text-xs font-semibold cursor-pointer"
                >
                  Permanent Delete
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. Convert Enquiry Modal */}
      {convertEnquiryTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">
              Convert Enquiry → Admitted Student
            </h3>
            <p className="text-light-on-surface-variant">
              Assign campus, class, and batch for <strong>{convertEnquiryTarget.studentName}</strong> ({convertEnquiryTarget.phone}).
            </p>
            <div className="space-y-2.5">
              <div>
                <label className="block font-semibold mb-1">Branch</label>
                <select
                  value={convertBranchId}
                  disabled={!isSuperAdmin}
                  onChange={(e) => setConvertBranchId(e.target.value as BranchId)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="sobhan">Sobhan HQ</option>
                  <option value="allalpatti">Allalpatti Branch</option>
                  <option value="online-global">Global Online</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Class</label>
                <input
                  type="text"
                  value={convertClassId}
                  onChange={(e) => setConvertClassId(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Batch</label>
                <select
                  value={convertBatchId}
                  onChange={(e) => setConvertBatchId(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  {distinctBatches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConvertEnquiryTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={crmBusyId === convertEnquiryTarget.enquiryId}
                onClick={() => void handleConfirmConvertEnquiry()}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
              >
                Confirm Admission
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Delete Enquiry Modal */}
      {deleteEnquiryTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">Delete Enquiry?</h3>
            <p className="text-light-on-surface-variant">
              Remove enquiry <strong>{deleteEnquiryTarget.enquiryId}</strong> for{' '}
              <strong>{deleteEnquiryTarget.studentName}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteEnquiryTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={crmBusyId === deleteEnquiryTarget.enquiryId}
                onClick={() => void handleConfirmDeleteEnquiry()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
              >
                Delete Enquiry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Reject Reason Modal */}
      {rejectModalApp && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl">
            <h3 className="font-display text-base text-light-primary">
              Reject Application — {rejectModalApp.full_name}
            </h3>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="w-full p-2.5 rounded-lg border border-light-outline-variant bg-light-surface text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalApp(null)}
                className="px-4 min-h-[40px] rounded-lg border border-light-outline-variant text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAppId === rejectModalApp.application_id}
                onClick={() => void handleConfirmRejectApp()}
                className="px-4 min-h-[40px] rounded-lg bg-light-error text-light-on-error text-xs font-semibold cursor-pointer"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. Create / Edit Batch Modal */}
      {batchModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">
              {batchModal.mode === 'create' ? 'Create New Batch' : `Edit Batch — ${batchModal.name}`}
            </h3>
            <form onSubmit={(e) => void handleSaveBatch(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Batch Name *</label>
                  <input
                    type="text"
                    required
                    value={batchModal.name}
                    onChange={(e) => setBatchModal({ ...batchModal, name: e.target.value })}
                    placeholder="e.g., Bio-Morning-A"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Branch</label>
                  <select
                    value={batchModal.branchId}
                    disabled={batchModal.mode === 'edit' || !isSuperAdmin}
                    onChange={(e) => setBatchModal({ ...batchModal, branchId: e.target.value as BranchId })}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant disabled:opacity-70"
                  >
                    <option value="sobhan">Sobhan HQ</option>
                    <option value="allalpatti">Allalpatti Branch</option>
                    <option value="online-global">Global Online</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Class Level</label>
                  <input
                    type="text"
                    value={batchModal.classLevel}
                    onChange={(e) => setBatchModal({ ...batchModal, classLevel: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Board</label>
                  <input
                    type="text"
                    value={batchModal.board}
                    onChange={(e) => setBatchModal({ ...batchModal, board: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Lead Teacher Name</label>
                  <input
                    type="text"
                    value={batchModal.teacherName}
                    onChange={(e) => setBatchModal({ ...batchModal, teacherName: e.target.value })}
                    placeholder="e.g., Chand Sir"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Seat Capacity</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={batchModal.capacity}
                    onChange={(e) => setBatchModal({ ...batchModal, capacity: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Schedule Summary</label>
                <input
                  type="text"
                  value={batchModal.scheduleSummary}
                  onChange={(e) => setBatchModal({ ...batchModal, scheduleSummary: e.target.value })}
                  placeholder="Mon–Sat • 7:00 AM – 8:30 AM"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Subjects</label>
                <div className="flex flex-wrap gap-1.5">
                  {SUBJECT_OPTIONS.map((sub) => {
                    const active = batchModal.subjects.includes(sub);
                    return (
                      <button
                        key={sub}
                        type="button"
                        onClick={() =>
                          setBatchModal({
                            ...batchModal,
                            subjects: active
                              ? batchModal.subjects.filter((x) => x !== sub)
                              : [...batchModal.subjects, sub],
                          })
                        }
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer ${
                          active
                            ? 'bg-light-primary text-light-on-primary border-light-primary'
                            : 'bg-light-surface border-light-outline-variant'
                        }`}
                      >
                        {sub}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBatchModal(null)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={batchSaving}
                  className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {batchSaving ? 'Saving...' : 'Save Batch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 8. Delete / Archive Batch Modal */}
      {deleteBatchTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">
              Archive or Delete Batch — {deleteBatchTarget.name}
            </h3>
            <p className="text-light-on-surface-variant">
              Currently {deleteBatchTarget.enrolledCount} enrolled student(s) in this batch.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteBatchTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={batchSaving}
                onClick={() => void handleConfirmDeleteBatch(false)}
                className="px-4 min-h-[38px] rounded-lg bg-amber-600 text-white font-semibold cursor-pointer"
              >
                Archive Batch
              </button>
              {isSuperAdmin && (
                <button
                  type="button"
                  disabled={batchSaving}
                  onClick={() => void handleConfirmDeleteBatch(true)}
                  className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
                >
                  Permanent Delete
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 9. Branded Printable Admission Form Modal */}
      {printStudent && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0">
          <div className="w-full max-w-2xl rounded-2xl bg-white text-slate-900 p-6 sm:p-8 space-y-5 shadow-2xl print:shadow-none print:rounded-none">
            <div className="flex items-start justify-between gap-4 border-b-2 border-light-primary pb-4">
              <div className="flex items-center gap-3">
                <img src={IMAGES.logo} alt="ERI Logo" className="w-12 h-12 rounded-xl object-contain border border-slate-200 p-1" />
                <div>
                  <h3 className="font-display text-lg font-bold text-light-primary">
                    EDUCATION REVOLUTION INSTITUTE
                  </h3>
                  <p className="text-[11px] font-semibold text-slate-600">
                    Shape Your Future Today • Official Student Admission Form
                  </p>
                </div>
              </div>
              <div className="text-right font-mono text-[11px]">
                <p className="font-bold text-light-primary">{printStudent.admissionNumber || printStudent.rollNo}</p>
                <p className="text-slate-500">Student ID: {printStudent.id}</p>
                <p className="text-slate-500">Session: {printStudent.academicSession || '2026-27'}</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Student Full Name</span>
                <span className="font-bold text-slate-900">{printStudent.name}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Campus Branch</span>
                <span className="font-semibold text-slate-900">{printStudent.branch}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Father / Guardian Name</span>
                <span className="font-semibold text-slate-900">{printStudent.guardian}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Mother&apos;s Name</span>
                <span className="font-semibold text-slate-900">{printStudent.motherName || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Date of Birth / Gender</span>
                <span className="font-semibold text-slate-900">
                  {[printStudent.dob || '—', printStudent.gender || '—'].join(' / ')}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Admission Date</span>
                <span className="font-mono font-semibold text-slate-900">{printStudent.admissionDate || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Class / Batch / Board</span>
                <span className="font-semibold text-slate-900">
                  {printStudent.classLevel} • {printStudent.batch} • {printStudent.board || 'CBSE'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Registered Mobile &amp; Email</span>
                <span className="font-mono text-slate-900">
                  {printStudent.phone} {printStudent.email ? `• ${printStudent.email}` : ''}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-slate-500 block text-[10px] uppercase">Address</span>
                <span className="text-slate-900">
                  {printStudent.address ||
                    [printStudent.district, printStudent.state, printStudent.city, printStudent.country]
                      .filter(Boolean)
                      .join(', ') ||
                    '—'}
                </span>
              </div>
              {printStudent.subjects && printStudent.subjects.length > 0 && (
                <div className="col-span-2">
                  <span className="text-slate-500 block text-[10px] uppercase">Enrolled Subjects</span>
                  <span className="font-semibold text-slate-900">{printStudent.subjects.join(', ')}</span>
                </div>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 grid grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Total Fee</span>
                <span className="font-mono font-bold">₹{printStudent.feeAmount.toLocaleString('en-IN')}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Paid</span>
                <span className="font-mono font-bold text-emerald-700">₹{printStudent.feePaid.toLocaleString('en-IN')}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Balance Due</span>
                <span className="font-mono font-bold text-amber-700">₹{printStudent.feeDue.toLocaleString('en-IN')}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-8 pt-6 text-[11px] text-slate-600">
              <div className="border-t border-slate-400 pt-1.5 text-center">Parent / Student Signature</div>
              <div className="border-t border-slate-400 pt-1.5 text-center">Authorized Institute Signatory</div>
            </div>

            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <button
                type="button"
                onClick={() => setPrintStudent(null)}
                className="px-4 min-h-[38px] rounded-lg border border-slate-300 text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-base">print</span>
                <span>Print Admission Form</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10. Super-Admin Student Branch Transfer Modal */}
      {transferModalOpen && selectedStudent && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg text-light-primary">Transfer Student Branch</h3>
                <p className="text-[11px] text-light-on-surface-variant">
                  Move {selectedStudent.name} ({selectedStudent.rollNo}) while preserving full attendance and fee history.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferModalOpen(false)}
                className="p-1 text-light-outline hover:text-light-primary cursor-pointer"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setTransferBusy(true);
                try {
                  const res = await transferStudentBranchApi(selectedStudent.id, {
                    targetBranchId: transferBranchId,
                    targetBatchId: transferBatchId.trim() || undefined,
                    targetClassId: transferClassId.trim() || undefined,
                    reason: transferReason.trim() || undefined,
                  });
                  setEditBranch(res.toBranchId);
                  setEditBatch(res.batchId);
                  setEditClass(res.classId);
                  await refreshAdminInbox({
                    includeArchivedStudents: includeArchived,
                    includeArchivedBatches: includeArchived,
                  });
                  setTransferModalOpen(false);
                  showToast(`Transferred ${selectedStudent.name} to ${res.toBranchId}. Historical records preserved.`);
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Unable to transfer student.');
                } finally {
                  setTransferBusy(false);
                }
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block font-semibold mb-1">Target Campus Branch</label>
                <select
                  value={transferBranchId}
                  onChange={(e) => setTransferBranchId(e.target.value as BranchId)}
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                >
                  <option value="sobhan">Sobhan Branch (HQ)</option>
                  <option value="allalpatti">Allalpatti Branch</option>
                  <option value="online-global">Online Global Wing</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Target Class (optional)</label>
                  <input
                    type="text"
                    value={transferClassId}
                    onChange={(e) => setTransferClassId(e.target.value)}
                    placeholder={selectedStudent.classLevel}
                    className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Target Batch (optional)</label>
                  <input
                    type="text"
                    value={transferBatchId}
                    onChange={(e) => setTransferBatchId(e.target.value)}
                    placeholder={selectedStudent.batch}
                    className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Transfer Reason (Audit Log)</label>
                <input
                  type="text"
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="e.g., Family relocation to Allalpatti"
                  className="w-full h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTransferModalOpen(false)}
                  className="px-4 h-9 rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferBusy}
                  className="px-4 h-9 rounded-lg bg-light-primary text-light-on-primary font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {transferBusy ? 'Transferring...' : 'Confirm Branch Transfer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminLayout>
  );
};
