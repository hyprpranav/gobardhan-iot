/**
 * auth.js — GOBARDHAN Role-Based Authentication & User Management
 *
 * Roles:
 *   - 'admin' (single permanent administrator: Dr. K. Sheikdavood / sheikdavood; cannot be deleted)
 *   - 'user'  (approved via Admin Requests Corner; permanent username & email)
 */

import * as fbService from './firebaseService.js';

const AUTH_KEY = 'gobardhan_auth';
export const ADMIN_USERNAME = 'sheikdavood';
export const ADMIN_EMAIL = 'sheikdavood@gmail.com';
export const ADMIN_NAME = 'Dr. K. Sheikdavood';
const ADMIN_DEFAULT_PASSWORD = '927624BEC066';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-z0-9_-]{3,24}$/;

/**
 * Compute hex SHA-256 hash using Web Crypto API.
 */
export async function hashPassword(plain) {
  const text = String(plain || '');
  const data = new TextEncoder().encode(`gobardhan_salt_v1:${text}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function _buildDefaultAdminRecord() {
  return {
    username: ADMIN_USERNAME,
    email: ADMIN_EMAIL,
    name: ADMIN_NAME,
    regNo: 'GUIDE-ECE',
    role: 'admin',
    permanent: true,
    status: 'approved',
    passwordHash: await hashPassword(ADMIN_DEFAULT_PASSWORD),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function _isAdminIdentifier(rawId) {
  return rawId === ADMIN_USERNAME || rawId === ADMIN_EMAIL;
}

function _saveSession(userRecord) {
  const session = {
    username: userRecord.username,
    email: userRecord.email,
    name: userRecord.name || userRecord.username,
    regNo: userRecord.regNo || '—',
    role: userRecord.role === 'admin' ? 'admin' : 'user',
    permanent: Boolean(userRecord.permanent),
    loginTime: Date.now(),
  };
  sessionStorage.setItem(AUTH_KEY, JSON.stringify(session));
  return session;
}

/**
 * Ensure the single permanent admin record exists in Firebase RTDB.
 */
export async function ensureAdminSeeded() {
  try {
    const existing = await fbService.getUserRecord(ADMIN_USERNAME);
    if (!existing) {
      const adminRec = await _buildDefaultAdminRecord();
      await fbService.saveUserRecord(ADMIN_USERNAME, adminRec);
      return adminRec;
    }
    return existing;
  } catch (err) {
    console.warn('[Auth] Could not verify admin record in Firebase:', err?.message || err);
    return null;
  }
}

/**
 * Authenticate a user or admin (by username OR email) against Firebase RTDB.
 * Redirects to Admin Dashboard when role === 'admin'.
 * @returns {Promise<{ success: boolean, session?: object, error?: string }>}
 */
export async function login(identifier, password) {
  const rawId = (identifier || '').trim().toLowerCase();
  const rawPwd = (password || '').trim();

  if (!rawId || !rawPwd) {
    return { success: false, error: 'Please enter both username/email and password.' };
  }

  try {
    const users = await fbService.listUsers();
    const userRecord = users.find(
      (u) => u && (u.username?.toLowerCase() === rawId || u.email?.toLowerCase() === rawId)
    );

    // Seed permanent admin on first login if not yet present in Firebase
    if (!userRecord && _isAdminIdentifier(rawId)) {
      if (rawPwd === ADMIN_DEFAULT_PASSWORD) {
        const seeded = await _buildDefaultAdminRecord();
        try {
          await fbService.saveUserRecord(ADMIN_USERNAME, seeded);
        } catch (seedErr) {
          console.warn('[Auth] Admin seed warning:', seedErr?.message);
        }
        return { success: true, session: _saveSession(seeded) };
      }
      return { success: false, error: 'Invalid admin username/email or password.' };
    }

    if (!userRecord) {
      // Check if user has a pending/declined sign-up request
      try {
        const reqs = await fbService.listSignupRequests();
        const pending = reqs.find(
          (r) => r && (r.username?.toLowerCase() === rawId || r.email?.toLowerCase() === rawId)
        );
        if (pending) {
          if (pending.status === 'pending') {
            return { success: false, error: 'Your access request is pending Admin approval.' };
          }
          if (pending.status === 'rejected') {
            return { success: false, error: 'Your access request was declined by the Admin.' };
          }
        }
      } catch (_) {}
      return { success: false, error: 'Invalid username, email, or password.' };
    }

    const incomingHash = await hashPassword(rawPwd);
    if (userRecord.passwordHash === incomingHash) {
      return { success: true, session: _saveSession(userRecord) };
    }

    return { success: false, error: 'Invalid username, email, or password.' };
  } catch (err) {
    // Offline emergency fallback for permanent admin only
    if (_isAdminIdentifier(rawId) && rawPwd === ADMIN_DEFAULT_PASSWORD) {
      const offlineAdmin = await _buildDefaultAdminRecord();
      return { success: true, session: _saveSession(offlineAdmin) };
    }
    return {
      success: false,
      error: `Unable to verify login (${fbService.formatFirebaseError(err)}).`,
    };
  }
}

/**
 * Submit a new user sign-up request for Admin approval.
 */
export async function requestSignup({ name, regNo, email, username, password, confirmPassword }) {
  const cleanName = (name || '').trim();
  const cleanRegNo = (regNo || '').trim();
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanUsername = (username || '').trim().toLowerCase();
  const cleanPwd = (password || '').trim();
  const cleanConfirm = (confirmPassword || '').trim();

  if (cleanName.length < 2) return { success: false, error: 'Full name must be at least 2 characters.' };
  if (cleanRegNo.length < 2) return { success: false, error: 'Register number is required.' };
  if (!EMAIL_RE.test(cleanEmail)) return { success: false, error: 'Please enter a valid email address.' };
  if (!USERNAME_RE.test(cleanUsername) || cleanUsername === ADMIN_USERNAME || cleanUsername === 'admin') {
    return {
      success: false,
      error: `Username must be 3–24 lowercase characters (a-z, 0-9, _, -) and cannot be "${ADMIN_USERNAME}" or "admin".`,
    };
  }
  if (cleanEmail === ADMIN_EMAIL) {
    return { success: false, error: 'This email is reserved for the permanent Admin.' };
  }
  if (cleanPwd.length < 6) return { success: false, error: 'Password must be at least 6 characters.' };
  if (cleanPwd !== cleanConfirm) return { success: false, error: 'Passwords do not match.' };

  try {
    const [existingUsers, existingReqs] = await Promise.all([
      fbService.listUsers(),
      fbService.listSignupRequests(),
    ]);

    const dupUser = existingUsers.find(
      (u) => u && (u.username?.toLowerCase() === cleanUsername || u.email?.toLowerCase() === cleanEmail)
    );
    if (dupUser) {
      return { success: false, error: 'An account with this username or email already exists.' };
    }

    const dupReq = existingReqs.find(
      (r) => r && r.status === 'pending' && (r.username?.toLowerCase() === cleanUsername || r.email?.toLowerCase() === cleanEmail)
    );
    if (dupReq) {
      return { success: false, error: 'A pending access request already exists for this username or email.' };
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const reqObj = {
      requestId,
      name: cleanName,
      regNo: cleanRegNo,
      username: cleanUsername,
      email: cleanEmail,
      passwordHash: await hashPassword(cleanPwd),
      status: 'pending',
      createdAt: Date.now(),
    };

    await fbService.saveSignupRequest(reqObj);
    return { success: true, requestId };
  } catch (err) {
    return { success: false, error: fbService.formatFirebaseError(err) };
  }
}

// ---- Admin Management Functions ----

export async function getAllUsers() {
  await ensureAdminSeeded();
  const users = await fbService.listUsers();
  return users.sort((a, b) => {
    if (a.username === ADMIN_USERNAME || a.role === 'admin') return -1;
    if (b.username === ADMIN_USERNAME || b.role === 'admin') return 1;
    return (a.username || '').localeCompare(b.username || '');
  });
}

export async function getPendingRequests() {
  const reqs = await fbService.listSignupRequests();
  return reqs.filter((r) => r && r.status === 'pending');
}

export async function approveSignupRequest(requestId) {
  const reqs = await fbService.listSignupRequests();
  const req = reqs.find((r) => r.requestId === requestId);
  if (!req) throw new Error('Signup request not found.');

  const newUser = {
    username: req.username,
    email: req.email,
    name: req.name,
    regNo: req.regNo,
    role: 'user',
    permanent: false,
    status: 'approved',
    passwordHash: req.passwordHash,
    createdAt: req.createdAt || Date.now(),
    approvedAt: Date.now(),
    updatedAt: Date.now(),
  };

  await fbService.saveUserRecord(req.username, newUser);
  await fbService.removeSignupRequest(requestId);
  return newUser;
}

export async function rejectSignupRequest(requestId) {
  await fbService.removeSignupRequest(requestId);
}

/**
 * Update ONLY editable details (name, regNo). Permanent username & email are preserved.
 */
export async function updateUserDetails(username, { name, regNo }) {
  const cleanName = (name || '').trim();
  const cleanRegNo = (regNo || '').trim();
  if (cleanName.length < 2) throw new Error('Name must be at least 2 characters.');
  if (cleanRegNo.length < 2) throw new Error('Register number is required.');

  const existing = await fbService.getUserRecord(username);
  if (!existing) throw new Error('User not found.');

  const updated = {
    ...existing,
    name: cleanName,
    regNo: cleanRegNo,
    updatedAt: Date.now(),
  };
  await fbService.saveUserRecord(username, updated);

  const cur = getSession();
  if (cur && cur.username === username) {
    _saveSession(updated);
  }
  return updated;
}

export async function resetUserPassword(username, newPassword) {
  const cleanPwd = (newPassword || '').trim();
  if (cleanPwd.length < 6) throw new Error('New password must be at least 6 characters.');

  const existing = await fbService.getUserRecord(username);
  if (!existing) throw new Error('User not found.');

  await fbService.patchUserRecord(username, {
    passwordHash: await hashPassword(cleanPwd),
    updatedAt: Date.now(),
  });
}

export async function deleteUser(username) {
  if (username === ADMIN_USERNAME || username === 'admin') {
    throw new Error('The permanent Admin account cannot be deleted.');
  }
  const existing = await fbService.getUserRecord(username);
  if (existing && (existing.permanent || existing.role === 'admin')) {
    throw new Error('The permanent Admin account cannot be deleted.');
  }
  await fbService.removeUserRecord(username);
}

export async function changeOwnPassword(currentPassword, newPassword, confirmPassword) {
  const session = getSession();
  if (!session?.username) throw new Error('Not logged in.');

  const curPwd = (currentPassword || '').trim();
  const nextPwd = (newPassword || '').trim();
  const confPwd = (confirmPassword || '').trim();

  if (nextPwd.length < 6) throw new Error('New password must be at least 6 characters.');
  if (nextPwd !== confPwd) throw new Error('New passwords do not match.');

  let userRec = await fbService.getUserRecord(session.username);
  if (!userRec && session.username === ADMIN_USERNAME) {
    userRec = await ensureAdminSeeded();
  }
  if (!userRec) throw new Error('User record not found in Firebase.');

  const curHash = await hashPassword(curPwd);
  if (userRec.passwordHash !== curHash) {
    throw new Error('Current password is incorrect.');
  }

  await fbService.patchUserRecord(session.username, {
    passwordHash: await hashPassword(nextPwd),
    updatedAt: Date.now(),
  });
}

// ---- Session Helpers ----

export function logout() {
  sessionStorage.removeItem(AUTH_KEY);
}

export function isAuthenticated() {
  try {
    const raw = sessionStorage.getItem(AUTH_KEY);
    if (!raw) return false;
    const session = JSON.parse(raw);
    return Boolean(session?.username);
  } catch {
    return false;
  }
}

export function getSession() {
  try {
    const raw = sessionStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function isAdmin() {
  return getSession()?.role === 'admin';
}
