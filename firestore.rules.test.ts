import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canAccessRoute, getDefaultRouteForUser } from './src/services/authService.ts';
import { RouteId, UserAccountProfile } from './src/types.ts';

function makeUser(overrides: Partial<UserAccountProfile> = {}): UserAccountProfile {
  return {
    uid: 'user_123',
    email: 'student@eri.edu.in',
    emailVerified: true,
    displayName: 'Test Scholar',
    role: 'student',
    curriculum: 'cbse',
    branchId: 'sobhan',
    accountStatus: 'active',
    enrollmentStatus: 'enrolled',
    timezone: 'IST',
    ...overrides,
  };
}

describe('Phase 1 RBAC Route Access & Cross-Role Isolation', () => {
  it('allows unauthenticated access ONLY to public homepage and login', () => {
    assert.equal(canAccessRoute('home', null).allowed, true);
    assert.equal(canAccessRoute('login', null).allowed, true);

    const protectedRoutes: RouteId[] = [
      'student',
      'international',
      'teacher',
      'teacher-analytics',
      'admin',
      'admin-students',
      'admin-fees',
      'exam',
      'library',
      'classroom',
      'videos',
      'science-lab',
      'sim-player',
    ];
    for (const r of protectedRoutes) {
      const res = canAccessRoute(r, null);
      assert.equal(res.allowed, false);
      assert.equal(res.reason, 'unauthenticated');
    }
  });

  it('blocks unverified email accounts without verified phone from protected routes until verified', () => {
    const unverified = makeUser({ emailVerified: false, phoneVerified: false });
    const res = canAccessRoute('student', unverified);
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'unverified_email');

    const phoneVerifiedStudent = makeUser({
      email: '',
      emailVerified: false,
      phoneNumber: '+919876543210',
      phoneVerified: true,
    });
    assert.equal(canAccessRoute('student', phoneVerifiedStudent).allowed, true);
  });

  it('blocks Rejected and Inactive admission statuses from protected routes', () => {
    const rejected = makeUser({ admissionStatus: 'Rejected' });
    assert.equal(canAccessRoute('student', rejected).allowed, false);
    assert.equal(canAccessRoute('student', rejected).reason, 'suspended');

    const inactive = makeUser({ admissionStatus: 'Inactive' });
    assert.equal(canAccessRoute('student', inactive).allowed, false);
    assert.equal(canAccessRoute('student', inactive).reason, 'suspended');
  });

  it('blocks students and international students from teacher and admin routes', () => {
    const stdStudent = makeUser({ role: 'student' });
    const intlStudent = makeUser({ role: 'international_student', curriculum: 'igcse', branchId: 'online-global' });

    for (const user of [stdStudent, intlStudent]) {
      assert.equal(canAccessRoute('student', user).allowed, true);
      assert.equal(canAccessRoute('international', user).allowed, true);
      assert.equal(canAccessRoute('teacher', user).allowed, false);
      assert.equal(canAccessRoute('teacher-analytics', user).allowed, false);
      assert.equal(canAccessRoute('admin', user).allowed, false);
      assert.equal(canAccessRoute('admin-students', user).allowed, false);
      assert.equal(canAccessRoute('admin-fees', user).allowed, false);
    }
  });

  it('allows teachers into teacher routes and blocks teachers from admin ERP routes', () => {
    const teacher = makeUser({ role: 'teacher' });
    assert.equal(canAccessRoute('teacher', teacher).allowed, true);
    assert.equal(canAccessRoute('teacher-analytics', teacher).allowed, true);
    assert.equal(canAccessRoute('admin', teacher).allowed, false);
    assert.equal(canAccessRoute('admin-fees', teacher).allowed, false);
  });

  it('grants admin full route access and denies suspended accounts everywhere protected', () => {
    const admin = makeUser({ role: 'admin', email: 'educationrevolution90@gmail.com' });
    assert.equal(canAccessRoute('admin', admin).allowed, true);
    assert.equal(canAccessRoute('teacher', admin).allowed, true);
    assert.equal(canAccessRoute('student', admin).allowed, true);

    const suspended = makeUser({ role: 'admin', accountStatus: 'suspended' });
    assert.equal(canAccessRoute('admin', suspended).allowed, false);
    assert.equal(canAccessRoute('admin', suspended).reason, 'suspended');
  });

  it('routes each role to its proper landing workspace', () => {
    assert.equal(getDefaultRouteForUser(makeUser({ role: 'admin' })), 'admin');
    assert.equal(getDefaultRouteForUser(makeUser({ role: 'teacher' })), 'teacher');
    assert.equal(getDefaultRouteForUser(makeUser({ role: 'international_student' })), 'international');
    assert.equal(getDefaultRouteForUser(makeUser({ role: 'student' })), 'student');
  });
});

describe('Firestore Security Rules & Blueprint Consistency (Phase 0/1)', () => {
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

  it('contains global default-deny rule, verified auth, and no email-only isAdmin bypass', () => {
    assert.ok(rules.includes("rules_version = '2';"));
    assert.ok(rules.includes('match /{document=**} {\n      allow read, write: if false;\n    }'));
    assert.ok(rules.includes('request.auth.token.email_verified == true'));
    assert.ok(!rules.includes('function isAdminEmail('));
    assert.ok(rules.includes('function isSuperAdmin()'));
    assert.ok(rules.includes('function hasBranchAccess(branchId)'));
    assert.ok(rules.includes('function isDesignatedSuperAdminBootstrap(userId)'));
  });

  it('protects every top-level collection declared in firebase-blueprint.json', () => {
    const topLevelMatches = [
      'match /users/{userId}',
      'match /admins/{userId}',
      'match /teachers/{teacherId}',
      'match /branches/{branchId}',
      'match /students/{studentId}',
      'match /featureConfig/{featureKey}',
      'match /accessGrants/{grantId}',
      'match /pricingPlans/{planId}',
      'match /feeRecords/{recordId}',
      'match /announcements/{announcementId}',
      'match /publicEnquiries/{enquiryId}',
      'match /notifications/{notificationId}',
      'match /admissionApplications/{applicationId}',
      'match /auditLogs/{logId}',
    ];
    for (const m of topLevelMatches) {
      assert.ok(rules.includes(m), `Missing match block: ${m}`);
    }
    assert.ok(rules.includes("request.auth.token.firebase.sign_in_provider == 'phone'"));
    assert.ok(Object.keys(blueprint.firestore).length >= 14);
  });

  it('enforces no public writes, super-admin catalog sync, branch scoping, and teacher financial exclusion', () => {
    assert.ok(
      rules.includes("incoming().diff(existing()).affectedKeys().hasOnly(['displayName', 'curriculum', 'timezone', 'updatedAt'])")
    );
    assert.ok(rules.includes('allow update, delete: if false;'));
    // Public enquiries must never permit unauthenticated client create
    assert.ok(rules.includes('allow create: if isValidId(enquiryId) && isAdmin()'));
    // Baseline catalog writes require isSuperAdmin()
    assert.ok(rules.includes('allow create, update: if isValidId(branchId) && isVerified() && isValidBranch(incoming(), branchId) && isSuperAdmin();'));
    assert.ok(rules.includes('&& isSuperAdmin();'));
    // Pricing plans explicitly deny teachers
    assert.ok(rules.includes('allow get: if isValidId(planId) && !isTeacher() && isVerified();'));
    assert.ok(rules.includes('allow list: if isVerified() && !isTeacher() && resource.data.coursePrice >= 0;'));
    // Branch-wise student and fee scoping
    assert.ok(rules.includes("|| (isAdmin() && resource.data.branchId == adminData().branchScope)"));
  });
});
