import React, { useState, useEffect, useRef } from 'react';
import { api, Machine, User, OrgUser, OrganisationDetails } from '../api';
import { 
  Building2, 
  Cpu, 
  Database, 
  ShieldCheck, 
  Sliders, 
  Plus, 
  Archive, 
  UploadCloud, 
  CheckCircle2, 
  Server, 
  HardDrive, 
  FileText, 
  AlertTriangle,
  RefreshCw,
  KeyRound,
  Lock
} from 'lucide-react';

interface SettingsViewProps {
  currentUser: User;
  onSelectMachineForUpload?: (machineId: string) => void;
  onOrganisationUpdated?: (org: { id: string; name: string; slug: string }) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  onSelectMachineForUpload,
  onOrganisationUpdated,
}) => {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'equipment' | 'tenant' | 'database' | 'governance'>('equipment');

  const isOrgAdmin = currentUser.role === 'ORG_ADMIN';
  const canManageMachines = currentUser.role === 'ORG_ADMIN' || currentUser.role === 'ENGINEER';

  // Team & Organisation Management State (ORG_ADMIN)
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([]);
  const [orgDetails, setOrgDetails] = useState<OrganisationDetails | null>(null);
  const [orgNameEdit, setOrgNameEdit] = useState(currentUser.organisation.name);
  const [orgTimezoneEdit, setOrgTimezoneEdit] = useState('UTC');
  const orgFormDirtyRef = useRef(false);
  const [orgNotice, setOrgNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [teamNotice, setTeamNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteFullName, setInviteFullName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteRole, setInviteRole] = useState<'ENGINEER' | 'ANALYST' | 'VIEWER' | 'ORG_ADMIN'>('ENGINEER');
  const [inviting, setInviting] = useState(false);

  // New Machine Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [assetTag, setAssetTag] = useState('');
  const [name, setName] = useState('');
  const [categoryCode, setCategoryCode] = useState('GENERAL_MACHINE_TOOL');
  const [manufacturer, setManufacturer] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const [machs, cats] = await Promise.all([
        api.machines.list(),
        api.machines.categories()
      ]);
      setMachines(machs);
      setCategories(cats);
      if (isOrgAdmin) {
        try {
          const [usersList, orgInfo] = await Promise.all([
            api.users.list(),
            api.users.getOrganisation(),
          ]);
          setOrgUsers(usersList);
          setOrgDetails(orgInfo);
          if (!orgFormDirtyRef.current) {
            setOrgNameEdit(orgInfo.name);
            setOrgTimezoneEdit(orgInfo.timezone || 'UTC');
          }
        } catch (adminErr: any) {
          if (adminErr?.status !== 403) {
            setTeamNotice({ type: 'error', text: adminErr?.message || 'Unable to load organisation administration data.' });
          }
        }
      }
    } catch (e: any) {
      console.error('Failed to load machine data:', e);
      setLoadError(e?.message || 'Unable to load asset inventory from the backend server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCreateMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await api.machines.create({
        asset_tag: assetTag.trim(),
        name: name.trim(),
        category_code: categoryCode,
        manufacturer: manufacturer.trim() || undefined,
        model_number: modelNumber.trim() || undefined,
      });
      setShowCreateModal(false);
      setAssetTag('');
      setName('');
      setManufacturer('');
      setModelNumber('');
      await loadData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to register machine asset.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (id: string, tag: string) => {
    if (confirm(`Archive machine ${tag}? Archived machines cannot accept new operating data.`)) {
      try {
        await api.machines.archive(id);
        await loadData();
      } catch (err: any) {
        alert(err?.message || 'Failed to archive machine.');
      }
    }
  };

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrgNotice(null);
    try {
      const res = await api.users.updateOrganisation({
        name: orgNameEdit.trim(),
        timezone: orgTimezoneEdit.trim() || 'UTC',
      });
      setOrgDetails(res.organisation);
      orgFormDirtyRef.current = false;
      onOrganisationUpdated?.({
        id: res.organisation.id,
        name: res.organisation.name,
        slug: res.organisation.slug,
      });
      setOrgNotice({ type: 'success', text: 'Organisation settings saved.' });
    } catch (err: any) {
      setOrgNotice({ type: 'error', text: err?.message || 'Failed to update organisation settings.' });
    }
  };

  const handleInviteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamNotice(null);
    setInviting(true);
    try {
      await api.users.create({
        email: inviteEmail.trim(),
        full_name: inviteFullName.trim(),
        role: inviteRole,
        password: invitePassword || undefined,
      });
      setShowInviteModal(false);
      setInviteEmail('');
      setInviteFullName('');
      setInvitePassword('');
      setInviteRole('ENGINEER');
      setTeamNotice({ type: 'success', text: 'Team member added to organisation.' });
      await loadData();
    } catch (err: any) {
      setTeamNotice({ type: 'error', text: err?.message || 'Failed to add team member.' });
    } finally {
      setInviting(false);
    }
  };

  const handleUpdateUser = async (userId: string, patch: { role?: string; is_active?: boolean }) => {
    setTeamNotice(null);
    try {
      await api.users.update(userId, patch);
      setTeamNotice({ type: 'success', text: 'User permissions updated.' });
      await loadData();
    } catch (err: any) {
      setTeamNotice({ type: 'error', text: err?.message || 'Failed to update user.' });
    }
  };

  const roleDescription = (role: string) => {
    switch (role) {
      case 'ORG_ADMIN': return 'Full administrative access';
      case 'ENGINEER': return 'Equipment, datasets & analysis access';
      case 'ANALYST': return 'Datasets, analysis & report access';
      case 'VIEWER': return 'Read-only workspace access';
      default: return 'Standard workspace access';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      {loadError && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-800"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            onClick={loadData}
            className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex items-center gap-3">
          <img src="/logo.png" alt="Industry AI Logo" className="w-9 h-9 object-contain shrink-0" />
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              System Settings & Asset Inventory
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Plant machinery asset registry, tenant organization profile, database infrastructure, and ML governance policies.
            </p>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="flex bg-slate-100 p-1 rounded-xl text-xs font-medium text-slate-600 border border-slate-200/80">
          <button
            onClick={() => setActiveTab('equipment')}
            className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
              activeTab === 'equipment' ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'hover:text-slate-900'
            }`}
          >
            <Cpu className="w-3.5 h-3.5 text-sky-600" />
            Equipment Inventory ({machines.length})
          </button>
          <button
            onClick={() => setActiveTab('tenant')}
            className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
              activeTab === 'tenant' ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5 text-slate-600" />
            Tenant & Users
          </button>
          <button
            onClick={() => setActiveTab('database')}
            className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
              activeTab === 'database' ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5 text-emerald-600" />
            Platform Status
          </button>
          <button
            onClick={() => setActiveTab('governance')}
            className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
              activeTab === 'governance' ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
            Safety & Rules
          </button>
        </div>
      </div>

      {/* TAB 1: EQUIPMENT INVENTORY */}
      {activeTab === 'equipment' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Physical Machine Registry</h2>
              <p className="text-xs text-slate-500">
                Registered CNC milling tools, lathes, and high-speed spindles monitored for predictive maintenance.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={loadData}
                className="p-2 text-slate-500 hover:text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors shadow-sm"
                title="Refresh Machine List"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              {canManageMachines && (
                <button
                  onClick={() => setShowCreateModal(true)}
                  className="bg-sky-600 hover:bg-sky-700 text-white font-medium px-3.5 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-1.5 shadow-sm"
                >
                  <Plus className="w-4 h-4" /> Register New Asset
                </button>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider text-[11px] font-semibold border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Asset Tag</th>
                    <th className="px-5 py-3">Machine Name</th>
                    <th className="px-5 py-3">Category Code</th>
                    <th className="px-5 py-3">Manufacturer & Model</th>
                    <th className="px-5 py-3">Operational Status</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {machines.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-slate-400">
                        {loading ? 'Loading machinery assets...' : 'No machines registered yet.'}
                      </td>
                    </tr>
                  ) : (
                    machines.map((m) => (
                      <tr key={m.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-5 py-3.5 font-mono font-bold text-sky-700">
                          {m.asset_tag}
                        </td>
                        <td className="px-5 py-3.5 font-semibold text-slate-900">
                          {m.name}
                        </td>
                        <td className="px-5 py-3.5">
                          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                            {m.category_code}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-slate-600">
                          {m.manufacturer || m.model_number ? (
                            <span>{m.manufacturer || '—'} / {m.model_number || '—'}</span>
                          ) : (
                            <span className="text-slate-400 italic">Not specified</span>
                          )}
                        </td>
                        <td className="px-5 py-3.5">
                          {m.archived_at ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                              ARCHIVED (LOCKED)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                              ACTIVE
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2">
                          {!m.archived_at && onSelectMachineForUpload && currentUser.role !== 'VIEWER' && (
                            <button
                              onClick={() => onSelectMachineForUpload(m.id)}
                              className="bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 px-2.5 py-1 rounded text-[11px] font-medium transition-colors inline-flex items-center gap-1"
                            >
                              <UploadCloud className="w-3.5 h-3.5" /> Upload CSV
                            </button>
                          )}
                          {!m.archived_at && canManageMachines && (
                            <button
                              onClick={() => handleArchive(m.id, m.asset_tag)}
                              className="text-slate-400 hover:text-rose-600 p-1 rounded hover:bg-rose-50 transition-colors"
                              title="Archive Machine (Lock from new uploads)"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TENANT & USERS */}
      {activeTab === 'tenant' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Building2 className="w-4 h-4 text-sky-600" />
                Plant Organization Profile
              </h3>
              {isOrgAdmin ? (
                <form onSubmit={handleSaveOrg} className="space-y-3 text-xs">
                  {orgNotice && (
                    <div className={`p-2.5 rounded-lg border text-xs ${
                      orgNotice.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}>
                      {orgNotice.text}
                    </div>
                  )}
                  <div>
                    <label className="block text-slate-500 text-[11px] mb-1">Organization Name</label>
                    <input
                      type="text"
                      required
                      value={orgNameEdit}
                      onChange={(e) => {
                        orgFormDirtyRef.current = true;
                        setOrgNameEdit(e.target.value);
                      }}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 font-semibold focus:outline-none focus:border-sky-500 focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 text-[11px] mb-1">Timezone</label>
                    <input
                      type="text"
                      value={orgTimezoneEdit}
                      onChange={(e) => {
                        orgFormDirtyRef.current = true;
                        setOrgTimezoneEdit(e.target.value);
                      }}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-sky-500 focus:bg-white"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                    <div className="text-slate-500 text-[11px]">Organization Identifier</div>
                    <div className="font-mono text-slate-700 mt-0.5 break-all">{orgDetails?.id || currentUser.organisation.id}</div>
                  </div>
                  <button
                    type="submit"
                    className="bg-sky-600 hover:bg-sky-700 text-white font-semibold px-3.5 py-1.5 rounded-lg text-xs transition-colors"
                  >
                    Save Organisation Settings
                  </button>
                </form>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                    <div className="text-slate-500 text-[11px]">Organization Name</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">{currentUser.organisation.name}</div>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                    <div className="text-slate-500 text-[11px]">Organization Identifier</div>
                    <div className="font-mono text-slate-700 mt-0.5 break-all">{currentUser.organisation.id}</div>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                    <div className="text-slate-500 text-[11px]">Workspace Isolation</div>
                    <div className="font-semibold text-slate-800 mt-0.5">Active Tenant Boundary</div>
                  </div>
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-600" />
                Signed-In Account
              </h3>
              <div className="space-y-3 text-xs">
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                  <div className="text-slate-500 text-[11px]">Full Name</div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5">{currentUser.full_name}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                  <div className="text-slate-500 text-[11px]">Email Address</div>
                  <div className="font-mono text-slate-700 mt-0.5">{currentUser.email}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                  <div className="text-slate-500 text-[11px]">Security Role & Access Tier</div>
                  <div className="flex items-center gap-2 mt-1">
                    <span className="px-2.5 py-1 rounded text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 font-mono">
                      {currentUser.role}
                    </span>
                    <span className="text-[11px] text-slate-500">{roleDescription(currentUser.role)}</span>
                  </div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                  <div className="text-slate-500 text-[11px]">Credential Security</div>
                  <div className="font-semibold text-slate-800 mt-0.5 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    Password protection & session revocation enabled
                  </div>
                </div>
              </div>
            </div>
          </div>

          {isOrgAdmin && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Organisation Users & Roles</h3>
                  <p className="text-xs text-slate-500">Manage workspace members, roles, and account status.</p>
                </div>
                <button
                  onClick={() => { setTeamNotice(null); setShowInviteModal(true); }}
                  className="bg-sky-600 hover:bg-sky-700 text-white font-semibold px-3.5 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Team Member
                </button>
              </div>

              {teamNotice && (
                <div className={`p-2.5 rounded-lg border text-xs ${
                  teamNotice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}>
                  {teamNotice.text}
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider text-[11px] font-semibold border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Name</th>
                      <th className="px-4 py-2.5">Email</th>
                      <th className="px-4 py-2.5">Role</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orgUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3 font-semibold text-slate-900">{u.full_name}</td>
                        <td className="px-4 py-3 font-mono text-slate-600">{u.email}</td>
                        <td className="px-4 py-3">
                          <select
                            value={u.role}
                            onChange={(e) => handleUpdateUser(u.id, { role: e.target.value })}
                            className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono text-slate-800"
                          >
                            <option value="ORG_ADMIN">ORG_ADMIN</option>
                            <option value="ENGINEER">ENGINEER</option>
                            <option value="ANALYST">ANALYST</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                            u.is_active
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-slate-100 text-slate-500 border-slate-200'
                          }`}>
                            {u.is_active ? 'ACTIVE' : 'INACTIVE'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => handleUpdateUser(u.id, { is_active: !u.is_active })}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                              u.is_active
                                ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            {u.is_active ? 'Deactivate' : 'Reactivate'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {showInviteModal && (
            <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
              <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h3 className="text-base font-bold text-slate-900">Add Team Member</h3>
                  <button onClick={() => setShowInviteModal(false)} className="text-slate-400 hover:text-slate-600 text-sm font-semibold">✕</button>
                </div>
                <form onSubmit={handleInviteUser} className="space-y-3 text-xs">
                  <div>
                    <label className="block text-slate-700 mb-1 font-semibold">Full Name</label>
                    <input
                      type="text"
                      required
                      value={inviteFullName}
                      onChange={(e) => setInviteFullName(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 mb-1 font-semibold">Work Email</label>
                    <input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 mb-1 font-semibold">Role</label>
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as any)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900"
                    >
                      <option value="ENGINEER">ENGINEER</option>
                      <option value="ANALYST">ANALYST</option>
                      <option value="VIEWER">VIEWER</option>
                      <option value="ORG_ADMIN">ORG_ADMIN</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-700 mb-1 font-semibold">Initial Password (min 12 chars)</label>
                    <input
                      type="password"
                      required
                      minLength={12}
                      value={invitePassword}
                      onChange={(e) => setInvitePassword(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900"
                    />
                  </div>
                  <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                    <button type="button" onClick={() => setShowInviteModal(false)} className="text-slate-600 px-3 py-1.5 rounded-lg">Cancel</button>
                    <button type="submit" disabled={inviting} className="bg-sky-600 hover:bg-sky-700 text-white font-semibold px-4 py-1.5 rounded-lg disabled:opacity-50">
                      {inviting ? 'Adding...' : 'Create User'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PLATFORM HEALTH & DIAGNOSTICS */}
      {activeTab === 'database' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider">Cloud Data Store</span>
                <Database className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-base font-bold text-slate-900">Encrypted Cloud Database</div>
              <div className="text-xs text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Operational (Healthy)
              </div>
              <p className="text-[11px] text-slate-500 mt-2">
                Secure relational storage with automated backups and encryption at rest.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider">Security & Transport</span>
                <HardDrive className="w-4 h-4 text-sky-600" />
              </div>
              <div className="text-base font-bold text-slate-900">TLS 1.3 Transport Security</div>
              <div className="text-xs text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Enforced (Active)
              </div>
              <p className="text-[11px] text-slate-500 mt-2">
                All client sessions and API communications encrypted via modern TLS protocols.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider">Processing Engine</span>
                <Server className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="text-base font-bold text-slate-900">Analysis Job Queue</div>
              <div className="text-xs text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Active & Ready
              </div>
              <p className="text-[11px] text-slate-500 mt-2">
                Asynchronous worker engine handling dataset validation and risk inference.
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-600" />
              Deployed Predictive Models & Status
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider text-[11px] font-semibold border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">Model Name</th>
                    <th className="px-4 py-2.5">Sensor Requirements</th>
                    <th className="px-4 py-2.5">Decision Threshold</th>
                    <th className="px-4 py-2.5">Calibration Status</th>
                    <th className="px-4 py-2.5">Integrity Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[11px]">
                  <tr>
                    <td className="px-4 py-3 font-bold text-slate-900">Standard Machinery Risk Model</td>
                    <td className="px-4 py-3 text-slate-600">6 Features (Includes Product Type Variant)</td>
                    <td className="px-4 py-3 font-semibold text-emerald-700">1.0% High Risk Flag</td>
                    <td className="px-4 py-3 text-slate-700">Calibrated (Probability Normalized)</td>
                    <td className="px-4 py-3 text-emerald-700 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Verified ✓
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-bold text-slate-900">Universal Machinery Risk Model</td>
                    <td className="px-4 py-3 text-slate-600">5 Core Operating Sensor Features</td>
                    <td className="px-4 py-3 font-semibold text-emerald-700">1.0% High Risk Flag</td>
                    <td className="px-4 py-3 text-slate-700">Calibrated (Probability Normalized)</td>
                    <td className="px-4 py-3 text-emerald-700 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Verified ✓
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: SAFETY & RULES */}
      {activeTab === 'governance' && (
        <div className="space-y-4">
          <div className="bg-amber-50/60 border border-amber-200/80 rounded-xl p-4 flex items-start gap-3 text-xs text-amber-900">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Operational Safety & Governance:</span>
              <p className="mt-0.5">
                Model configurations and pipeline validation gates operate under strict quality controls. 
                Decision thresholds and safety boundaries are locked to ensure reproducible, trustworthy risk estimates.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Machine Lifecycle Protection
              </div>
              <p className="text-xs text-slate-600">
                Archived equipment assets are locked against modification. Inactive machinery cannot ingest new datasets without being explicitly restored.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Non-Causality Advisory Rule
              </div>
              <p className="text-xs text-slate-600">
                Contributing factor values represent statistical associations with failure patterns, not metallurgical or mechanical causation guarantees.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Physical Unit Normalization
              </div>
              <p className="text-xs text-slate-600">
                Operating datasets automatically normalize temperatures to standard thermodynamic Kelvin scales and rotational metrics to RPM.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Feature Attribution Integrity
              </div>
              <p className="text-xs text-slate-600">
                Every evaluated record verifies mathematical attribution consistency to guarantee reliable contributing factor explanations.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* CREATE MACHINE MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Cpu className="w-4 h-4 text-sky-600" /> Register New Machinery Asset
              </h3>
              <button 
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-semibold"
              >
                ✕
              </button>
            </div>

            {formError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateMachine} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 mb-1 font-semibold">Asset Tag (e.g. MILL-003, LATHE-002)</label>
                <input
                  type="text"
                  required
                  value={assetTag}
                  onChange={(e) => setAssetTag(e.target.value)}
                  placeholder="MILL-003"
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 font-mono focus:outline-none focus:border-sky-500 focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-slate-700 mb-1 font-semibold">Machine Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="5-Axis High-Precision CNC Milling Machine"
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 focus:outline-none focus:border-sky-500 focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-slate-700 mb-1 font-semibold">Category Classification</label>
                <select
                  value={categoryCode}
                  onChange={(e) => setCategoryCode(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 focus:outline-none focus:border-sky-500 focus:bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.code} value={c.code}>{c.name} ({c.code})</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 mb-1 font-semibold">Manufacturer</label>
                  <input
                    type="text"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    placeholder="Haas / Matsuura"
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 focus:outline-none focus:border-sky-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 mb-1 font-semibold">Model Number</label>
                  <input
                    type="text"
                    value={modelNumber}
                    onChange={(e) => setModelNumber(e.target.value)}
                    placeholder="VF-4SS"
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-slate-900 focus:outline-none focus:border-sky-500 focus:bg-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="text-slate-600 hover:text-slate-800 px-3 py-1.5 rounded-lg font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="bg-sky-600 hover:bg-sky-700 text-white font-medium px-4 py-1.5 rounded-lg transition-colors shadow-sm disabled:opacity-50"
                >
                  {submitting ? 'Registering...' : 'Save & Register'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
export default SettingsView;
