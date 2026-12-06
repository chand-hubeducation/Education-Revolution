import React, { useMemo, useState } from 'react';
import { AdminLayout } from '../components/AdminLayout';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import {
  createFeeLedgerEntryApi,
  createFeePlanApi,
  createRazorpayOrder,
  deleteFeeLedgerEntryApi,
  deleteFeePlanApi,
  dispatchWhatsAppMessage,
  updateFeeLedgerEntryApi,
  updateFeePlanApi,
} from '../services/apiService';
import { BranchId, FeeLedgerEntry, FeePlanRecord } from '../types';

type FeeTab = 'ledger' | 'plans';

export const FeeManagement: React.FC = () => {
  const {
    currentUser,
    students,
    feePlans,
    feeLedger,
    feeSummary,
    integrationStatus,
    refreshAdminInbox,
    showToast,
  } = useApp();

  const isSuperAdmin = currentUser?.role === 'admin';
  const razorpayEnabled = Boolean(integrationStatus?.razorpayConfigured);

  const [activeTab, setActiveTab] = useState<FeeTab>('ledger');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Paid' | 'Partial' | 'Unpaid'>('All');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeReceiptLedgerId, setActiveReceiptLedgerId] = useState<string>('');
  const [busyAction, setBusyAction] = useState(false);

  // WhatsApp composer
  const [reminderRecipient, setReminderRecipient] = useState('Parent / Guardian');
  const [reminderPhone, setReminderPhone] = useState('');
  const [reminderBody, setReminderBody] = useState('');

  // Create Fee Invoice Modal
  const [showCreateInvoice, setShowCreateInvoice] = useState(false);
  const [invStudentId, setInvStudentId] = useState('');
  const [invPlanId, setInvPlanId] = useState('');
  const [invLabel, setInvLabel] = useState('Monthly Tuition Fee');
  const [invBaseAmount, setInvBaseAmount] = useState('2500');
  const [invDiscount, setInvDiscount] = useState('0');
  const [invPaid, setInvPaid] = useState('0');
  const [invMethod, setInvMethod] = useState('Cash / Counter');
  const [invNotes, setInvNotes] = useState('');

  // Record Payment Modal (partial or full)
  const [payTarget, setPayTarget] = useState<FeeLedgerEntry | null>(null);
  const [payAddAmount, setPayAddAmount] = useState('');
  const [payDiscount, setPayDiscount] = useState('0');
  const [payMethod, setPayMethod] = useState('Cash / Counter');
  const [payNotes, setPayNotes] = useState('');

  // Delete Ledger Confirmation Modal
  const [deleteLedgerTarget, setDeleteLedgerTarget] = useState<FeeLedgerEntry | null>(null);

  // Fee Plan Modal (Create / Edit)
  const [planModal, setPlanModal] = useState<{
    mode: 'create' | 'edit';
    planId?: string;
    name: string;
    branchId: BranchId | 'all';
    classLevel: string;
    frequency: FeePlanRecord['frequency'];
    amount: string;
    currency: string;
    description: string;
    active: boolean;
  } | null>(null);
  const [deletePlanTarget, setDeletePlanTarget] = useState<FeePlanRecord | null>(null);

  const filteredLedger = useMemo(() => {
    const q = search.trim().toLowerCase();
    return feeLedger.filter((entry) => {
      const matchStatus = statusFilter === 'All' || entry.status === statusFilter;
      const matchSearch =
        !q ||
        (entry.studentName || '').toLowerCase().includes(q) ||
        (entry.rollNo || '').toLowerCase().includes(q) ||
        entry.billingLabel.toLowerCase().includes(q) ||
        (entry.receiptNo || '').toLowerCase().includes(q);
      return matchStatus && matchSearch;
    });
  }, [feeLedger, statusFilter, search]);

  const activeReceiptEntry =
    feeLedger.find((e) => e.ledgerId === activeReceiptLedgerId) || filteredLedger[0] || feeLedger[0] || null;
  const activeReceiptStudent = activeReceiptEntry
    ? students.find((s) => s.id === activeReceiptEntry.studentId)
    : undefined;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openReminderForEntry = (entry: FeeLedgerEntry) => {
    const stu = students.find((s) => s.id === entry.studentId);
    const phone = stu?.phone || '';
    const guardian = stu?.guardian || 'Parent / Guardian';
    setReminderRecipient(`${entry.studentName || entry.studentId} (${phone || 'No phone on file'})`);
    setReminderPhone(phone);
    setReminderBody(
      `Dear ${guardian}, tuition fee invoice (${entry.billingLabel}) for ${
        entry.studentName || entry.studentId
      } (${entry.classLevel || stu?.classLevel || ''}) has pending balance ₹${entry.dueAmount.toLocaleString(
        'en-IN'
      )}. Kindly pay at the institute counter or via UPI.`
    );
    showToast(`Loaded WhatsApp fee reminder for ${entry.studentName || entry.studentId}.`);
  };

  const handleOpenCreateInvoice = () => {
    const firstStu = students[0];
    setInvStudentId(firstStu?.id || '');
    setInvPlanId('');
    setInvLabel('Tuition Fee — 2026-27');
    setInvBaseAmount(firstStu?.branchId === 'online-global' ? '6500' : '2500');
    setInvDiscount('0');
    setInvPaid('0');
    setInvMethod('Cash / Counter');
    setInvNotes('');
    setShowCreateInvoice(true);
  };

  const handleSelectPlanForInvoice = (planId: string) => {
    setInvPlanId(planId);
    const plan = feePlans.find((p) => p.planId === planId);
    if (plan) {
      setInvLabel(plan.name);
      setInvBaseAmount(String(plan.amount));
    }
  };

  const handleSubmitCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invStudentId) {
      showToast('Select a student first.');
      return;
    }
    setBusyAction(true);
    try {
      const res = await createFeeLedgerEntryApi({
        studentId: invStudentId,
        planId: invPlanId || null,
        billingLabel: invLabel.trim() || 'Tuition Fee',
        baseAmount: Number(invBaseAmount || 0),
        discountAmount: Number(invDiscount || 0),
        paidAmount: Number(invPaid || 0),
        paymentMethod: Number(invPaid || 0) > 0 ? invMethod : undefined,
        notes: invNotes.trim() || undefined,
      });
      setShowCreateInvoice(false);
      setActiveReceiptLedgerId(res.entry.ledgerId);
      await refreshAdminInbox();
      showToast(`Created fee entry ${res.entry.ledgerId} (Status: ${res.entry.status}).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create fee invoice.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenPayModal = (entry: FeeLedgerEntry) => {
    setPayTarget(entry);
    setPayAddAmount(String(entry.dueAmount));
    setPayDiscount(String(entry.discountAmount || 0));
    setPayMethod(entry.paymentMethod || 'Cash / Counter');
    setPayNotes(entry.notes || '');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setBusyAction(true);
    try {
      const res = await updateFeeLedgerEntryApi(payTarget.ledgerId, {
        addPaymentAmount: Math.max(0, Number(payAddAmount || 0)),
        discountAmount: Math.max(0, Number(payDiscount || 0)),
        paymentMethod: payMethod,
        notes: payNotes.trim() || undefined,
      });
      setPayTarget(null);
      setActiveReceiptLedgerId(res.entry.ledgerId);
      await refreshAdminInbox();
      showToast(
        `Recorded payment for ${res.entry.studentName || res.entry.studentId}. Receipt: ${
          res.entry.receiptNo || res.entry.ledgerId
        } (${res.entry.status}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to record payment.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeleteLedger = async () => {
    if (!deleteLedgerTarget) return;
    setBusyAction(true);
    try {
      await deleteFeeLedgerEntryApi(deleteLedgerTarget.ledgerId);
      setDeleteLedgerTarget(null);
      await refreshAdminInbox();
      showToast(`Deleted ledger entry ${deleteLedgerTarget.ledgerId} & recalculated student balance.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete ledger entry.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!planModal) return;
    setBusyAction(true);
    try {
      if (planModal.mode === 'create') {
        await createFeePlanApi({
          name: planModal.name.trim(),
          branchId: planModal.branchId,
          classLevel: planModal.classLevel.trim() || 'All Classes',
          frequency: planModal.frequency,
          amount: Math.max(0, Number(planModal.amount || 0)),
          currency: planModal.currency || 'INR',
          description: planModal.description.trim(),
          active: planModal.active,
        });
        showToast(`Created fee plan: ${planModal.name.trim()}.`);
      } else if (planModal.planId) {
        await updateFeePlanApi(planModal.planId, {
          name: planModal.name.trim(),
          branchId: planModal.branchId,
          classLevel: planModal.classLevel.trim() || 'All Classes',
          frequency: planModal.frequency,
          amount: Math.max(0, Number(planModal.amount || 0)),
          currency: planModal.currency || 'INR',
          description: planModal.description.trim(),
          active: planModal.active,
        });
        showToast(`Updated fee plan: ${planModal.name.trim()}.`);
      }
      setPlanModal(null);
      await refreshAdminInbox();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save fee plan.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeletePlan = async () => {
    if (!deletePlanTarget) return;
    setBusyAction(true);
    try {
      await deleteFeePlanApi(deletePlanTarget.planId);
      setDeletePlanTarget(null);
      await refreshAdminInbox();
      showToast(`Deleted fee plan ${deletePlanTarget.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete fee plan.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRazorpayAction = async () => {
    if (!razorpayEnabled || !activeReceiptEntry) {
      showToast('Online Razorpay payments are currently disabled (optional integration). Record counter payments above.');
      return;
    }
    setBusyAction(true);
    try {
      const amountInr = Math.max(1, activeReceiptEntry.dueAmount || activeReceiptEntry.netAmount);
      const res = await createRazorpayOrder({
        amountInr,
        receipt: `fee_${activeReceiptEntry.rollNo || activeReceiptEntry.studentId}`.slice(0, 38),
        notes: {
          ledgerId: activeReceiptEntry.ledgerId,
          studentId: activeReceiptEntry.studentId,
          studentName: activeReceiptEntry.studentName || '',
        },
      });
      showToast(`Razorpay order ${res.order.id} created for ₹${amountInr.toLocaleString('en-IN')}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to initiate Razorpay order.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDispatchWhatsApp = async () => {
    if (!reminderPhone.trim()) {
      showToast('Select a student with a phone number or enter a valid phone number.');
      return;
    }
    setBusyAction(true);
    try {
      await dispatchWhatsAppMessage({ toPhone: reminderPhone, message: reminderBody });
      showToast(`WhatsApp reminder sent via Meta Cloud API to ${reminderRecipient}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'WhatsApp delivery unavailable.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <AdminLayout
      title="Fee Plans, Verified Ledger & Receipts"
      subtitle="Manage fee structures, record partial/full counter payments, apply discounts & generate receipts"
    >
      {/* 4 KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Total Collected (Verified)</p>
          <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
            ₹{feeSummary.totalCollected.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-success font-semibold">
            {feeLedger.filter((e) => e.status === 'Paid').length} Paid Invoices
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Pending Dues</p>
          <p className="font-display text-2xl text-light-error tabular-nums mt-1">
            ₹{feeSummary.totalDue.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-error font-semibold">
            {feeLedger.filter((e) => e.status !== 'Paid').length} Open / Partial Accounts
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Total Discounts Applied</p>
          <p className="font-display text-2xl text-light-secondary tabular-nums mt-1">
            ₹{feeSummary.totalDiscount.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-on-surface-variant font-semibold">
            Net Billed: ₹{feeSummary.totalNet.toLocaleString('en-IN')}
          </span>
        </div>
        <div className="rounded-xl bg-light-primary text-light-on-primary p-4 flex flex-col justify-between gap-2">
          <div>
            <p className="font-label text-xs text-light-primary-container">Fee Operations</p>
            <p className="font-title text-sm font-bold mt-0.5">
              {selectedIds.length > 0 ? `${selectedIds.length} Ledger Rows Selected` : `${feePlans.length} Active Plans`}
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenCreateInvoice}
            className="w-full py-2 rounded-lg bg-light-surface-container-lowest text-light-primary font-label text-xs font-bold hover:bg-light-primary-container cursor-pointer"
          >
            + Create Fee Invoice / Payment
          </button>
        </div>
      </section>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`px-4 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              activeTab === 'ledger'
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary'
            }`}
          >
            Verified Fee Ledger ({feeLedger.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('plans')}
            className={`px-4 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              activeTab === 'plans'
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary'
            }`}
          >
            Fee Plans ({feePlans.length})
          </button>
        </div>

        {activeTab === 'plans' && isSuperAdmin && (
          <button
            type="button"
            onClick={() =>
              setPlanModal({
                mode: 'create',
                name: '',
                branchId: 'all',
                classLevel: 'Class 10',
                frequency: 'Monthly',
                amount: '1800',
                currency: 'INR',
                description: '',
                active: true,
              })
            }
            className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
          >
            + Create Fee Plan
          </button>
        )}
      </div>

      {/* ================================================================
          TAB 1: VERIFIED LEDGER + RECEIPT + WHATSAPP
          ================================================================ */}
      {activeTab === 'ledger' && (
        <>
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1">
                <h2 className="font-title text-base font-bold text-light-primary">Verified Student Fee Ledger</h2>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search student, roll no, invoice, receipt..."
                  className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs min-w-56"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['All', 'Paid', 'Partial', 'Unpaid'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1 rounded-full font-label text-xs font-semibold cursor-pointer ${
                      statusFilter === st
                        ? 'bg-light-primary text-light-on-primary'
                        : 'bg-light-surface-container text-light-on-surface-variant'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {filteredLedger.length === 0 ? (
              <div className="py-10 text-center space-y-2 text-xs text-light-on-surface-variant">
                <p className="font-bold text-light-primary">No ledger entries match this filter.</p>
                <p>Click <strong>+ Create Fee Invoice / Payment</strong> to bill a student or log a counter receipt.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <th className="py-2.5 pr-3">Sel</th>
                      <th className="py-2.5 pr-3">Student</th>
                      <th className="py-2.5 pr-3">Billing Item</th>
                      <th className="py-2.5 pr-3">Base / Disc / Net</th>
                      <th className="py-2.5 pr-3">Paid</th>
                      <th className="py-2.5 pr-3">Due</th>
                      <th className="py-2.5 pr-3">Status</th>
                      <th className="py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant/40">
                    {filteredLedger.map((entry) => (
                      <tr key={entry.ledgerId} className="hover:bg-light-surface-container-low/60">
                        <td className="py-3 pr-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(entry.ledgerId)}
                            onChange={() => toggleSelect(entry.ledgerId)}
                          />
                        </td>
                        <td className="py-3 pr-3">
                          <p className="font-bold text-light-primary">{entry.studentName || entry.studentId}</p>
                          <p className="font-mono text-[10px] text-light-on-surface-variant">
                            {entry.rollNo || entry.studentId} • {entry.branchId}
                          </p>
                        </td>
                        <td className="py-3 pr-3">
                          <p className="font-semibold text-light-primary">{entry.billingLabel}</p>
                          {entry.receiptNo && (
                            <p className="font-mono text-[10px] text-light-secondary">{entry.receiptNo}</p>
                          )}
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-[11px]">
                          ₹{entry.baseAmount.toLocaleString('en-IN')}
                          {entry.discountAmount > 0 && (
                            <span className="text-emerald-700"> −₹{entry.discountAmount.toLocaleString('en-IN')}</span>
                          )}
                          <span className="block font-bold text-light-primary">
                            Net ₹{entry.netAmount.toLocaleString('en-IN')}
                          </span>
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-emerald-700 font-semibold">
                          ₹{entry.paidAmount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-light-error font-semibold">
                          ₹{entry.dueAmount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-3">
                          <span
                            className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                              entry.status === 'Paid'
                                ? 'bg-success-container text-on-success-container'
                                : entry.status === 'Partial'
                                ? 'bg-warning-container text-on-warning-container'
                                : 'bg-light-error-container text-light-on-error-container'
                            }`}
                          >
                            {entry.status}
                          </span>
                        </td>
                        <td className="py-3 text-right space-x-2 whitespace-nowrap">
                          {entry.dueAmount > 0 && (
                            <button
                              type="button"
                              onClick={() => handleOpenPayModal(entry)}
                              className="text-success font-semibold hover:underline cursor-pointer"
                            >
                              Record Payment
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setActiveReceiptLedgerId(entry.ledgerId)}
                            className="text-light-secondary font-semibold hover:underline cursor-pointer"
                          >
                            Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => openReminderForEntry(entry)}
                            className="text-light-primary font-semibold hover:underline cursor-pointer"
                          >
                            Remind
                          </button>
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => setDeleteLedgerTarget(entry)}
                              className="text-light-error font-semibold hover:underline cursor-pointer"
                            >
                              Delete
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

          {/* Receipt Preview + Individual Reminder Composer */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {activeReceiptEntry && (
              <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-light-outline-variant/50 pb-4">
                  <div className="flex items-center gap-3">
                    <SafeImage
                      src={IMAGES.logo}
                      alt="ERI Logo"
                      className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 border border-light-outline-variant/40 shrink-0"
                      fallbackText="ERI"
                    />
                    <div>
                      <h3 className="font-display text-base text-light-primary">Verified Fee Receipt</h3>
                      <p className="font-mono text-xs text-light-secondary">
                        {activeReceiptEntry.receiptNo || activeReceiptEntry.ledgerId}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full font-label text-xs font-bold ${
                      activeReceiptEntry.status === 'Paid'
                        ? 'bg-success-container text-on-success-container'
                        : activeReceiptEntry.status === 'Partial'
                        ? 'bg-warning-container text-on-warning-container'
                        : 'bg-light-error-container text-light-on-error-container'
                    }`}
                  >
                    {activeReceiptEntry.status}
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Scholar Name</span>
                    <span className="font-bold text-light-primary">
                      {activeReceiptEntry.studentName || activeReceiptEntry.studentId}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Roll No / Class</span>
                    <span className="font-mono">
                      {activeReceiptEntry.rollNo || activeReceiptEntry.studentId} •{' '}
                      {activeReceiptEntry.classLevel || activeReceiptStudent?.classLevel || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Billing Description</span>
                    <span className="font-semibold">{activeReceiptEntry.billingLabel}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Base Amount</span>
                    <span className="font-mono">₹{activeReceiptEntry.baseAmount.toLocaleString('en-IN')}</span>
                  </div>
                  {activeReceiptEntry.discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount Applied</span>
                      <span className="font-mono">−₹{activeReceiptEntry.discountAmount.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Payment Mode</span>
                    <span>{activeReceiptEntry.paymentMethod || 'Pending Counter / Online'}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-light-outline-variant/40 text-sm font-bold text-light-primary">
                    <span>Amount Paid</span>
                    <span className="font-mono">₹{activeReceiptEntry.paidAmount.toLocaleString('en-IN')}</span>
                  </div>
                  {activeReceiptEntry.dueAmount > 0 && (
                    <div className="flex justify-between text-xs font-bold text-light-error">
                      <span>Remaining Balance Due</span>
                      <span className="font-mono">₹{activeReceiptEntry.dueAmount.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                </div>

                <div className="rounded-lg bg-light-surface-container border border-light-outline-variant/60 px-3 py-2 text-[11px] text-light-on-surface-variant">
                  {razorpayEnabled ? (
                    <>
                      Optional Razorpay online checkout is <strong>enabled</strong>. You can initiate an order or record
                      counter payments above.
                    </>
                  ) : (
                    <>
                      Online Razorpay checkout is disabled by default (optional integration). Record offline/counter fees
                      using <strong>Record Payment</strong> above.
                    </>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!razorpayEnabled || busyAction}
                    onClick={() => void handleRazorpayAction()}
                    className={`min-h-[44px] rounded-lg font-label text-xs font-semibold border ${
                      razorpayEnabled
                        ? 'bg-light-primary text-light-on-primary border-light-primary hover:bg-light-secondary cursor-pointer'
                        : 'bg-light-surface-container text-light-outline border-light-outline-variant/60 cursor-not-allowed'
                    }`}
                  >
                    {razorpayEnabled ? 'Create Razorpay Payment Order' : 'Razorpay Checkout (Disabled — Optional)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container cursor-pointer"
                  >
                    Print / Save Receipt PDF
                  </button>
                </div>
              </section>
            )}

            <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 space-y-4">
              <h3 className="font-title text-base font-bold text-light-primary">Parent WhatsApp Fee Reminder</h3>
              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Recipient</label>
                  <input
                    type="text"
                    value={reminderRecipient}
                    onChange={(e) => setReminderRecipient(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Phone Number (E.164)</label>
                  <input
                    type="tel"
                    value={reminderPhone}
                    onChange={(e) => setReminderPhone(e.target.value)}
                    placeholder="+91 98352..."
                    className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">WhatsApp Message</label>
                  <textarea
                    rows={4}
                    value={reminderBody}
                    onChange={(e) => setReminderBody(e.target.value)}
                    placeholder="Select 'Remind' next to any student ledger row to auto-compose..."
                    className="w-full p-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleDispatchWhatsApp()}
                  className="w-full py-2.5 rounded-lg bg-success text-on-success font-label text-xs font-bold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  Send Individual Reminder
                </button>
              </div>
            </section>
          </div>
        </>
      )}

      {/* ================================================================
          TAB 2: FEE PLANS MANAGEMENT
          ================================================================ */}
      {activeTab === 'plans' && (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {feePlans.map((plan) => (
            <article
              key={plan.planId}
              className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 text-xs"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-title text-base font-bold text-light-primary">{plan.name}</h3>
                    <p className="text-light-on-surface-variant">
                      {plan.classLevel} • Branch: {plan.branchId}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      plan.active
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {plan.active ? 'Active' : 'Paused'}
                  </span>
                </div>
                <p className="font-display text-2xl text-light-primary">
                  ₹{plan.amount.toLocaleString('en-IN')}{' '}
                  <span className="font-sans text-xs font-semibold text-light-on-surface-variant">
                    / {plan.frequency}
                  </span>
                </p>
                {plan.description && <p className="text-light-on-surface-variant">{plan.description}</p>}
              </div>

              {isSuperAdmin && (
                <div className="flex items-center gap-2 pt-2 border-t border-light-outline-variant/40">
                  <button
                    type="button"
                    onClick={() =>
                      setPlanModal({
                        mode: 'edit',
                        planId: plan.planId,
                        name: plan.name,
                        branchId: plan.branchId,
                        classLevel: plan.classLevel,
                        frequency: plan.frequency,
                        amount: String(plan.amount),
                        currency: plan.currency,
                        description: plan.description || '',
                        active: plan.active,
                      })
                    }
                    className="flex-1 min-h-[36px] rounded-lg border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                  >
                    Edit Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletePlanTarget(plan)}
                    className="px-3 min-h-[36px] rounded-lg border border-light-error/50 text-light-error font-semibold hover:bg-light-error-container/30 cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              )}
            </article>
          ))}
        </section>
      )}

      {/* ================================================================
          MODALS
          ================================================================ */}

      {/* Create Fee Invoice Modal */}
      {showCreateInvoice && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">Create Fee Invoice / Counter Receipt</h3>
            <form onSubmit={(e) => void handleSubmitCreateInvoice(e)} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">Student *</label>
                <select
                  required
                  value={invStudentId}
                  onChange={(e) => setInvStudentId(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="">Select Student...</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.rollNo}) • {s.classLevel}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Fee Plan (Optional)</label>
                <select
                  value={invPlanId}
                  onChange={(e) => handleSelectPlanForInvoice(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="">Custom Billing Amount</option>
                  {feePlans
                    .filter((p) => p.active)
                    .map((p) => (
                      <option key={p.planId} value={p.planId}>
                        {p.name} ({p.frequency}) — ₹{p.amount}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Billing Label *</label>
                <input
                  type="text"
                  required
                  value={invLabel}
                  onChange={(e) => setInvLabel(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Base ₹</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={invBaseAmount}
                    onChange={(e) => setInvBaseAmount(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Discount ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={invDiscount}
                    onChange={(e) => setInvDiscount(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Paid Now ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={invPaid}
                    onChange={(e) => setInvPaid(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Payment Method</label>
                <select
                  value={invMethod}
                  onChange={(e) => setInvMethod(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="Cash / Counter">Cash / Counter</option>
                  <option value="UPI">UPI</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Card">Card</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Notes</label>
                <input
                  type="text"
                  value={invNotes}
                  onChange={(e) => setInvNotes(e.target.value)}
                  placeholder="Optional remark or scholarship note"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateInvoice(false)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Create Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">Record Counter / Partial Payment</h3>
            <p className="text-light-on-surface-variant">
              <strong>{payTarget.studentName || payTarget.studentId}</strong> — {payTarget.billingLabel}. Current
              balance due: <strong>₹{payTarget.dueAmount.toLocaleString('en-IN')}</strong>.
            </p>
            <form onSubmit={(e) => void handleSubmitPayment(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Payment Amount Now ₹ *</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={payAddAmount}
                    onChange={(e) => setPayAddAmount(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Total Discount ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={payDiscount}
                    onChange={(e) => setPayDiscount(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Payment Method</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="Cash / Counter">Cash / Counter</option>
                  <option value="UPI">UPI</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Card">Card</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Receipt / Payment Note</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayTarget(null)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-success text-on-success font-semibold cursor-pointer"
                >
                  {busyAction ? 'Recording...' : 'Verify & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Ledger Entry Modal */}
      {deleteLedgerTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">Delete Fee Ledger Entry?</h3>
            <p className="text-light-on-surface-variant">
              Remove <strong>{deleteLedgerTarget.billingLabel}</strong> ({deleteLedgerTarget.ledgerId}) for{' '}
              <strong>{deleteLedgerTarget.studentName || deleteLedgerTarget.studentId}</strong>? Student fee balances will
              be recalculated automatically.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteLedgerTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleConfirmDeleteLedger()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
              >
                Delete Entry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fee Plan Create / Edit Modal */}
      {planModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">
              {planModal.mode === 'create' ? 'Create Fee Plan' : `Edit Fee Plan — ${planModal.name}`}
            </h3>
            <form onSubmit={(e) => void handleSavePlan(e)} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">Plan Name *</label>
                <input
                  type="text"
                  required
                  value={planModal.name}
                  onChange={(e) => setPlanModal({ ...planModal, name: e.target.value })}
                  placeholder="e.g., Class 12 Biology Quarterly"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Branch Scope</label>
                  <select
                    value={planModal.branchId}
                    onChange={(e) => setPlanModal({ ...planModal, branchId: e.target.value as BranchId | 'all' })}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="all">All Branches</option>
                    <option value="sobhan">Sobhan HQ</option>
                    <option value="allalpatti">Allalpatti Branch</option>
                    <option value="online-global">Global Online</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Frequency</label>
                  <select
                    value={planModal.frequency}
                    onChange={(e) =>
                      setPlanModal({ ...planModal, frequency: e.target.value as FeePlanRecord['frequency'] })
                    }
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="Monthly">Monthly</option>
                    <option value="Quarterly">Quarterly</option>
                    <option value="Half-yearly">Half-yearly</option>
                    <option value="Annual">Annual</option>
                    <option value="Custom">Custom</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Class Level</label>
                  <input
                    type="text"
                    value={planModal.classLevel}
                    onChange={(e) => setPlanModal({ ...planModal, classLevel: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Amount ₹ *</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={planModal.amount}
                    onChange={(e) => setPlanModal({ ...planModal, amount: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Description</label>
                <input
                  type="text"
                  value={planModal.description}
                  onChange={(e) => setPlanModal({ ...planModal, description: e.target.value })}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <label className="inline-flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={planModal.active}
                  onChange={(e) => setPlanModal({ ...planModal, active: e.target.checked })}
                />
                <span>Plan is Active</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPlanModal(null)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Save Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Plan Confirmation */}
      {deletePlanTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">Delete Fee Plan?</h3>
            <p className="text-light-on-surface-variant">
              Delete <strong>{deletePlanTarget.name}</strong>? Existing ledger entries linked to this plan remain intact.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletePlanTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleConfirmDeletePlan()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
              >
                Delete Plan
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
};
