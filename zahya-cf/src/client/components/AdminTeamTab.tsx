import {
  Check,
  Copy,
  Link2,
  Mail,
  MessageCircle,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { HoldToConfirmButton, triggerParticleBurst } from './MotionPrimitives.tsx';
import { BranchScopePicker } from './BranchControls.tsx';
import { formatDurationLabel } from '../../shared/pricing.ts';
import { STORE_PERMISSIONS } from '../../shared/staffAllocation.ts';
import type {
  StoreBranch,
  StorePermission,
  StoreRole,
  StoreTeamMember,
} from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function AdminTeamTab({
  storeName,
  branches = [],
  roles,
  team,
  adminFetch,
  uploadMedia,
  onSaved,
  onError,
}: {
  storeName: string;
  branches?: StoreBranch[];
  roles: StoreRole[];
  team: StoreTeamMember[];
  adminFetch: AuthedFetcher;
  uploadMedia: (f: File) => Promise<string>;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  // View toggle state
  const [teamView, setTeamView] = useState<'members' | 'roles'>('members');

  // Team member modal state
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<StoreTeamMember | null>(null);
  const [createdInviteMember, setCreatedInviteMember] = useState<StoreTeamMember | null>(null);
  const [copiedId, setCopiedId] = useState('');
  const [rotatingInviteId, setRotatingInviteId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('preset_staff');
  const [isStaff, setIsStaff] = useState(true);
  const [isActive, setIsActive] = useState(true);
  const [specialty, setSpecialty] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingMember, setSavingMember] = useState(false);

  // Custom role modal state
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<StoreRole | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleIsStaffDefault, setRoleIsStaffDefault] = useState(false);
  const [rolePerms, setRolePerms] = useState<StorePermission[]>(['view_schedule']);
  const [savingRole, setSavingRole] = useState(false);

  function openNewMember() {
    setCreatedInviteMember(null);
    setEditingMember(null);
    setDisplayName('');
    setEmail('');
    const defaultRole = roles[0] ?? { id: 'preset_staff', isStaffDefault: true };
    setRoleId(defaultRole.id);
    setIsStaff(Boolean(defaultRole.isStaffDefault));
    setIsActive(true);
    setSpecialty('');
    setAvatarUrl('');
    setBranchIds([]);
    setMemberModalOpen(true);
  }

  function openEditMember(member: StoreTeamMember) {
    setCreatedInviteMember(null);
    setEditingMember(member);
    setDisplayName(member.displayName);
    setEmail(member.email);
    setRoleId(member.roleId || 'preset_staff');
    setIsStaff(member.isStaff);
    setIsActive(member.isActive);
    setSpecialty(member.specialty);
    setAvatarUrl(member.avatarUrl);
    setBranchIds(member.branchIds ?? []);
    setMemberModalOpen(true);
  }

  function buildInviteUrl(inviteToken: string): string {
    return `${window.location.origin}/join/${encodeURIComponent(inviteToken)}`;
  }

  function buildWhatsAppInviteUrl(member: StoreTeamMember): string {
    const url = buildInviteUrl(member.inviteToken);
    const text = `Hi ${member.displayName}! You are invited to join ${storeName} (${member.roleName}) on Zahya.\nOpen this link to sign in & access your studio schedule:\n${url}\n\nأهلاً ${member.displayName}! تمت دعوتك للانضمام إلى فريق ${storeName} (${member.roleName}) على زاهية:\n${url}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }

  function copyInviteLink(member: StoreTeamMember) {
    if (!member.inviteToken) return;
    void navigator.clipboard.writeText(buildInviteUrl(member.inviteToken));
    setCopiedId(member.id);
    window.setTimeout(() => setCopiedId((cur) => (cur === member.id ? '' : cur)), 2500);
  }

  async function regenerateInviteLink(member: StoreTeamMember, resetAccess = false) {
    setRotatingInviteId(member.id);
    onError('');
    try {
      const res = await adminFetch(`/api/admin/team/${encodeURIComponent(member.id)}/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetAccess }),
      });
      const data = (await res.json().catch(() => ({}))) as { member?: StoreTeamMember; error?: string };
      if (!res.ok || !data.member) throw new Error(data.error || 'Could not generate invite link.');
      if (editingMember?.id === member.id) {
        setEditingMember(data.member);
      }
      if (createdInviteMember?.id === member.id) {
        setCreatedInviteMember(data.member);
      }
      await onSaved(`Fresh invite link ready for ${data.member.displayName}!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Invite refresh failed.');
    } finally {
      setRotatingInviteId('');
    }
  }

  function handleRoleDropdownChange(nextRoleId: string) {
    setRoleId(nextRoleId);
    const picked = roles.find((r) => r.id === nextRoleId);
    if (picked && !editingMember) {
      setIsStaff(picked.isStaffDefault);
    }
  }

  async function saveMember(e: FormEvent) {
    e.preventDefault();
    if (savingMember || uploadingAvatar) return;
    setSavingMember(true);
    onError('');
    try {
      const payload = {
        displayName,
        email,
        roleId,
        isStaff,
        isActive,
        specialty,
        avatarUrl,
        branchIds,
      };
      const res = await adminFetch(
        editingMember ? `/api/admin/team/${encodeURIComponent(editingMember.id)}` : '/api/admin/team',
        {
          method: editingMember ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { member?: StoreTeamMember; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save team member.');
      if (!editingMember && data.member?.inviteToken) {
        setCreatedInviteMember(data.member);
        void navigator.clipboard?.writeText(buildInviteUrl(data.member.inviteToken)).catch(() => {});
        setCopiedId(data.member.id);
        window.setTimeout(() => setCopiedId((cur) => (cur === data.member?.id ? '' : cur)), 3000);
        await onSaved('Team member added — share their invite link below!');
      } else {
        setMemberModalOpen(false);
        await onSaved(editingMember ? 'Team member updated!' : 'Team member added!');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingMember(false);
    }
  }

  async function toggleMemberActive(member: StoreTeamMember) {
    onError('');
    const res = await adminFetch(`/api/admin/team/${encodeURIComponent(member.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !member.isActive }),
    });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      onError(d.error || 'Update failed.');
      return;
    }
    await onSaved(member.isActive ? `${member.displayName} paused.` : `${member.displayName} activated.`);
  }

  async function removeMember(member: StoreTeamMember) {
    onError('');
    const res = await adminFetch(`/api/admin/team/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      onError(d.error || 'Delete failed.');
      return;
    }
    await onSaved(`${member.displayName} removed.`);
  }

  function openNewRole() {
    setEditingRole(null);
    setRoleName('');
    setRoleIsStaffDefault(false);
    setRolePerms(['view_schedule']);
    setRoleModalOpen(true);
  }

  function openEditRole(role: StoreRole) {
    setEditingRole(role);
    setRoleName(role.name);
    setRoleIsStaffDefault(role.isStaffDefault);
    setRolePerms(role.permissions);
    setRoleModalOpen(true);
  }

  async function saveRole(e: FormEvent) {
    e.preventDefault();
    if (savingRole) return;
    setSavingRole(true);
    onError('');
    try {
      const payload = {
        name: roleName,
        isStaffDefault: roleIsStaffDefault,
        permissions: rolePerms,
      };
      const res = await adminFetch(
        editingRole ? `/api/admin/roles/${encodeURIComponent(editingRole.id)}` : '/api/admin/roles',
        {
          method: editingRole ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save custom role.');
      setRoleModalOpen(false);
      await onSaved(editingRole ? 'Custom role updated!' : 'Custom role created!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingRole(false);
    }
  }

  async function removeRole(role: StoreRole) {
    onError('');
    const res = await adminFetch(`/api/admin/roles/${encodeURIComponent(role.id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      onError(d.error || 'Could not delete role.');
      return;
    }
    await onSaved(`Deleted role "${role.name}".`);
  }

  const bookableCount = team.filter((m) => m.isStaff && m.isActive).length;
  const pickedMemberRole = roles.find((r) => r.id === roleId);

  return (
    <div className="space-y-5">
      {/* Segmented Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-2xl border border-stone-200 bg-white p-1">
          <button
            type="button"
            onClick={() => setTeamView('members')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              teamView === 'members' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
            }`}
          >
            <Users size={14} /> Members ({team.length})
          </button>
          <button
            type="button"
            onClick={() => setTeamView('roles')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              teamView === 'roles' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
            }`}
          >
            <Shield size={14} /> Roles ({roles.length})
          </button>
        </div>

        {teamView === 'members' ? (
          <button type="button" onClick={openNewMember} className="primary-button min-h-10 bg-ink px-4 text-xs">
            <Plus size={15} /> Add Member
          </button>
        ) : (
          <button type="button" onClick={openNewRole} className="primary-button min-h-10 bg-ink px-4 text-xs">
            <Plus size={15} /> New Role
          </button>
        )}
      </div>

      {/* 1. Team & Specialists Section */}
      {teamView === 'members' && (
      <section className="space-y-4">
        {team.length === 0 ? (
          <div className="surface-card p-10 text-center space-y-2">
            <Users size={26} className="mx-auto text-stone-300" />
            <p className="text-sm font-semibold text-ink">No team members yet</p>
            <button type="button" onClick={openNewMember} className="primary-button mt-2 bg-ink text-xs">
              <Plus size={14} /> Add Member
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {team.map((member) => (
              <article
                key={member.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    {member.avatarUrl ? (
                      <img
                        src={member.avatarUrl}
                        alt={member.displayName}
                        className="h-12 w-12 shrink-0 rounded-xl border border-stone-200 object-cover"
                      />
                    ) : (
                      <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-stone-100 font-display text-lg font-medium text-ink">
                        {member.displayName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="truncate font-display text-lg font-medium text-ink">
                          {member.displayName}
                        </h3>
                        <span className="status-tag py-0.5 text-[10px]">
                          <span
                            className={`h-[5px] w-[5px] rounded-full ${
                              member.isActive ? 'bg-emerald-600' : 'bg-stone-400'
                            }`}
                          />
                          {member.isActive ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-stone-600">{member.roleName}</p>
                      {member.specialty && (
                        <p className="truncate text-[11px] text-stone-500">{member.specialty}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[10px] font-medium">
                    {member.isStaff && (
                      <span className="status-tag py-0.5 text-[10px]">
                        <span className="h-[5px] w-[5px] rounded-full bg-emerald-600" />
                        Bookable Staff
                      </span>
                    )}
                    {member.email ? (
                      <span className="status-tag py-0.5 text-[10px]">
                        <span
                          className={`h-[5px] w-[5px] rounded-full ${
                            member.clerkUserId ? 'bg-emerald-600' : 'bg-amber-500'
                          }`}
                        />
                        {member.clerkUserId ? 'Clerk Joined' : 'Clerk Invited'}
                      </span>
                    ) : (
                      <span className="status-tag py-0.5 text-[10px] text-stone-600">
                        Booking-only profile
                      </span>
                    )}
                  </div>

                  {member.email && (
                    <p className="flex items-center gap-1.5 truncate text-[11px] text-stone-500">
                      <Mail size={11} className="shrink-0" /> {member.email}
                    </p>
                  )}

                  {!member.clerkUserId && member.inviteToken && (
                    <div className="flex flex-wrap gap-1.5 rounded-xl border border-stone-200 bg-stone-50 p-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          triggerParticleBurst(e.currentTarget, { color: '#10b981' });
                          copyInviteLink(member);
                        }}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        {copiedId === member.id ? (
                          <>
                            <Check size={12} className="text-emerald-600" /> Copied Link
                          </>
                        ) : (
                          <>
                            <Copy size={12} /> Copy Invite Link
                          </>
                        )}
                      </button>
                      <a
                        href={buildWhatsAppInviteUrl(member)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:brightness-95"
                      >
                        <MessageCircle size={12} /> WhatsApp
                      </a>
                    </div>
                  )}

                  {member.isStaff && member.workload && (
                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-stone-50 p-2.5 text-center text-[11px]">
                      <div>
                        <p className="text-stone-500">Today</p>
                        <p className="font-semibold text-ink tabular-nums">
                          {member.workload.todayBookings} ({formatDurationLabel(member.workload.todayMinutes)})
                        </p>
                      </div>
                      <div>
                        <p className="text-stone-500">7-Day Load</p>
                        <p className="font-semibold text-ink tabular-nums">
                          {member.workload.weekBookings} bookings
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex gap-2 border-t border-stone-100 pt-3">
                  <button
                    type="button"
                    onClick={() => openEditMember(member)}
                    className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium hover:bg-stone-50"
                  >
                    <Pencil size={12} className="inline me-1" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleMemberActive(member)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium hover:bg-stone-50"
                  >
                    {member.isActive ? <PauseCircle size={12} /> : <PlayCircle size={12} />}
                    {member.isActive ? 'Pause' : 'Enable'}
                  </button>
                  <HoldToConfirmButton
                    compact
                    ariaLabel={`Hold to remove ${member.displayName}`}
                    icon={<Trash2 size={13} />}
                    onConfirm={() => removeMember(member)}
                  />
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      )}

      {/* 2. Roles & Permissions Section */}
      {teamView === 'roles' && (
      <section className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {roles.map((role) => (
            <div
              key={role.id}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Shield size={15} className="shrink-0 text-stone-500" />
                    <h3 className="font-display text-lg font-medium text-ink">{role.name}</h3>
                  </div>
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600">
                    {role.isBuiltin ? 'Built-in' : 'Custom'}
                  </span>
                </div>

                {role.isStaffDefault && (
                  <span className="status-tag py-0.5 text-[10px]">
                    <span className="h-[5px] w-[5px] rounded-full bg-emerald-600" />
                    Bookable Staff by default
                  </span>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {role.permissions.length === 0 ? (
                    <span className="text-[11px] text-stone-500">Booking profile only (no admin access)</span>
                  ) : (
                    role.permissions.map((permId) => {
                      const info = STORE_PERMISSIONS.find((p) => p.id === permId);
                      return (
                        <span
                          key={permId}
                          className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-700"
                        >
                          {info?.label ?? permId}
                        </span>
                      );
                    })
                  )}
                </div>
              </div>

              {!role.isBuiltin && (
                <div className="flex gap-2 border-t border-stone-100 pt-3">
                  <button
                    type="button"
                    onClick={() => openEditRole(role)}
                    className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium hover:bg-stone-50"
                  >
                    <Pencil size={12} className="inline me-1" /> Edit Permissions
                  </button>
                  <HoldToConfirmButton
                    compact
                    ariaLabel={`Hold to delete role ${role.name}`}
                    icon={<Trash2 size={13} />}
                    onConfirm={() => removeRole(role)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      )}

      {/* Team Member Modal */}
      {memberModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setMemberModalOpen(false)}
        >
          {createdInviteMember ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className="grid max-h-[90vh] w-full max-w-lg gap-4 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:p-6"
            >
              <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
                <div className="flex items-center gap-2">
                  <Link2 size={18} className="text-emerald-600" />
                  <h3 className="font-display text-2xl font-medium">Invite Link Ready!</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setMemberModalOpen(false)}
                  className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
                >
                  <X size={16} />
                </button>
              </div>

              <p className="text-xs leading-5 text-stone-600">
                Send this one-tap link to <b>{createdInviteMember.displayName}</b> ({createdInviteMember.roleName}). They just open it and sign in with Google or email — no manual setup needed.
              </p>

              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Staff Invite Link</p>
                <p className="mt-1 break-all font-mono text-xs text-ink">
                  {buildInviteUrl(createdInviteMember.inviteToken)}
                </p>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => copyInviteLink(createdInviteMember)}
                  className="primary-button bg-ink text-xs"
                >
                  {copiedId === createdInviteMember.id ? <Check size={14} /> : <Copy size={14} />}
                  {copiedId === createdInviteMember.id ? 'Copied to Clipboard!' : 'Copy Invite Link'}
                </button>
                <a
                  href={buildWhatsAppInviteUrl(createdInviteMember)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 hover:brightness-95"
                >
                  <MessageCircle size={14} /> Send on WhatsApp
                </a>
              </div>

              <div className="flex justify-between gap-2 border-t border-stone-100 pt-3">
                <button
                  type="button"
                  onClick={openNewMember}
                  className="rounded-[10px] border border-stone-200 px-3.5 py-2 text-xs font-medium hover:bg-stone-50"
                >
                  + Add Another Member
                </button>
                <button
                  type="button"
                  onClick={() => setMemberModalOpen(false)}
                  className="rounded-[10px] bg-stone-900 px-4 py-2 text-xs font-semibold text-white"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
          <form
            onSubmit={saveMember}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[90vh] w-full max-w-lg gap-4 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
              <h3 className="font-display text-2xl font-medium">
                {editingMember ? `Edit: ${editingMember.displayName}` : 'Add Team Member'}
              </h3>
              <button
                type="button"
                onClick={() => setMemberModalOpen(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="field-label">Name</label>
              <input
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Nadia or Salma"
                className="field-input"
              />
            </div>

            <div>
              <label className="field-label">Clerk Sign-In Email (optional for booking-only staff)</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="teammate@gmail.com"
                className="field-input"
              />
              <p className="mt-1 text-[11px] text-stone-500">
                Right after adding, you&apos;ll get a <b>one-tap invite link</b> to send via WhatsApp or copy (even if you leave email blank). If you enter their email, signing in at <code>/admin/login</code> also links them automatically.
              </p>
            </div>

            <div>
              <label className="field-label">Role</label>
              <select
                value={roleId}
                onChange={(e) => handleRoleDropdownChange(e.target.value)}
                className="field-input"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} {r.isBuiltin ? '' : '(Custom)'}
                  </option>
                ))}
              </select>
              {pickedMemberRole && (
                <p className="mt-1 text-[11px] text-stone-500">
                  Permissions:{' '}
                  {pickedMemberRole.permissions.length === 0
                    ? 'None (profile only)'
                    : pickedMemberRole.permissions
                        .map((id) => STORE_PERMISSIONS.find((p) => p.id === id)?.label ?? id)
                        .join(' · ')}
                </p>
              )}
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-xs">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={isStaff}
                onChange={(e) => setIsStaff(e.target.checked)}
              />
              <span>
                <span className="block font-semibold text-ink">
                  Bookable specialist for client appointments
                </span>
                <span className="mt-0.5 block text-[11px] text-stone-500">
                  Appears in the booking staff picker and receives balanced bookings when clients choose &ldquo;Any available&rdquo;.
                </span>
              </span>
            </label>

            <div>
              <label className="field-label">Specialty / Short Title (optional)</label>
              <input
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                placeholder="e.g. Senior Hair Stylist, Piercing Artist"
                className="field-input"
              />
            </div>

            {branches.length > 1 && (
              <BranchScopePicker
                branches={branches}
                value={branchIds}
                onChange={setBranchIds}
                label="Assigned Branches"
              />
            )}

            <div className="flex flex-wrap items-center gap-3">
              {avatarUrl && (
                <img
                  src={avatarUrl}
                  alt={displayName || 'Staff'}
                  className="h-11 w-11 shrink-0 rounded-xl border border-stone-200 object-cover"
                />
              )}
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs font-medium">
                <Upload size={13} />
                <span>{uploadingAvatar ? 'Uploading…' : 'Upload photo'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setUploadingAvatar(true);
                    void uploadMedia(file)
                      .then(setAvatarUrl)
                      .catch((err: unknown) => onError(err instanceof Error ? err.message : 'Upload failed'))
                      .finally(() => setUploadingAvatar(false));
                  }}
                />
              </label>
              <input
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="Or paste photo URL…"
                className="field-input flex-1 text-xs"
              />
            </div>

            {editingMember && (
              <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-3">
                <label className="flex items-center gap-2 text-xs font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  Active on team
                </label>
                <div className="border-t border-stone-200 pt-2.5">
                  {editingMember.clerkUserId ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-stone-600">
                        Joined via Clerk ({editingMember.email || 'linked'})
                      </span>
                      <button
                        type="button"
                        disabled={rotatingInviteId === editingMember.id}
                        onClick={() => void regenerateInviteLink(editingMember, true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        <RefreshCw size={11} /> Reset &amp; New Invite Link
                      </button>
                    </div>
                  ) : editingMember.inviteToken ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyInviteLink(editingMember)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-100"
                      >
                        {copiedId === editingMember.id ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                        {copiedId === editingMember.id ? 'Copied!' : 'Copy Invite Link'}
                      </button>
                      <button
                        type="button"
                        disabled={rotatingInviteId === editingMember.id}
                        onClick={() => void regenerateInviteLink(editingMember, false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                      >
                        <RefreshCw size={11} /> New Link
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            )}

            <div className="flex gap-2 border-t border-stone-100 pt-3">
              <button type="submit" disabled={savingMember || uploadingAvatar} className="primary-button bg-ink">
                {savingMember ? 'Saving…' : editingMember ? 'Save Changes' : 'Add Member & Get Link'}
              </button>
              <button
                type="button"
                onClick={() => setMemberModalOpen(false)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                Cancel
              </button>
            </div>
          </form>
          )}
        </div>
      )}

      {/* Custom Role Modal */}
      {roleModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setRoleModalOpen(false)}
        >
          <form
            onSubmit={saveRole}
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[90vh] w-full max-w-lg gap-4 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
              <h3 className="font-display text-2xl font-medium">
                {editingRole ? `Edit Role: ${editingRole.name}` : 'Create Custom Role'}
              </h3>
              <button
                type="button"
                onClick={() => setRoleModalOpen(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="field-label">Role Name</label>
              <input
                required
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder="e.g. Front Desk, Senior Makeup Artist, Gallery Editor"
                className="field-input"
              />
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-xs">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={roleIsStaffDefault}
                onChange={(e) => setRoleIsStaffDefault(e.target.checked)}
              />
              <span>
                <span className="block font-semibold text-ink">Mark members as bookable Staff by default</span>
                <span className="mt-0.5 block text-[11px] text-stone-500">
                  Turn on if this role performs client appointments (e.g. Senior Stylist). Turn off for back-office roles.
                </span>
              </span>
            </label>

            <div className="space-y-2">
              <label className="field-label">Permissions</label>
              {STORE_PERMISSIONS.map((perm) => {
                const checked = rolePerms.includes(perm.id);
                return (
                  <label
                    key={perm.id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                      checked ? 'border-ink bg-stone-50' : 'border-stone-200 bg-white hover:bg-stone-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={checked}
                      onChange={() =>
                        setRolePerms((cur) =>
                          cur.includes(perm.id) ? cur.filter((p) => p !== perm.id) : [...cur, perm.id],
                        )
                      }
                    />
                    <span className="flex-1">
                      <span className="flex items-center gap-1.5 font-semibold text-ink">
                        {perm.label}
                        {checked && <Check size={12} className="text-emerald-600" />}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-stone-500">{perm.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex gap-2 border-t border-stone-100 pt-3">
              <button type="submit" disabled={savingRole} className="primary-button bg-ink">
                {savingRole ? 'Saving…' : editingRole ? 'Save Role' : 'Create Role'}
              </button>
              <button
                type="button"
                onClick={() => setRoleModalOpen(false)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
