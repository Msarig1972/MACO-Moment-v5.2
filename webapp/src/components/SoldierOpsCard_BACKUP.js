import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Pause, Play, Square, Settings, TrendingUp, TrendingDown, Clock, DollarSign, Target, PlayCircle, AlertCircle, Trash2, Info } from 'lucide-react';
import { useWS } from '../ws/WebSocketManager';
import { useStore } from '../state/store';
import { cn } from '../lib/ui';
import { useState } from 'react';
import { TemplateEditor } from './TemplateEditor';
export function SoldierOpsCard({ soldier }) {
    const { send } = useWS();
    const { accounts, selectedAccountId, updateSoldier, removeSoldier } = useStore();
    const accountName = accounts.find(a => a.id === soldier.accountId)?.name || soldier.accountId;
    const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false);
    const [isStarting, setIsStarting] = useState(false);
    const [validationError, setValidationError] = useState(null);
    const [showWarning, setShowWarning] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);
    const validateConfig = () => {
        // Validate account selection
        if (!selectedAccountId || selectedAccountId === 'all') {
            return { valid: false, error: 'Please select a specific account' };
        }
        // Validate soldier configuration
        if (!soldier.capitalU || soldier.capitalU < 1) {
            return { valid: false, error: `Invalid capital: $${soldier.capitalU}. Must be at least $1` };
        }
        if (!soldier.goalU || soldier.goalU <= soldier.capitalU) {
            return { valid: false, error: `Invalid goal: $${soldier.goalU}. Must be greater than capital ($${soldier.capitalU})` };
        }
        // Validate reinvest percentage
        const reinvest = soldier.reinvestPercent || 100;
        if (reinvest < 0 || reinvest > 100) {
            return { valid: false, error: `Invalid reinvest: ${reinvest}%. Must be 0-100%` };
        }
        // Check if soldier is in ready state
        if (soldier.status !== 'ready') {
            return { valid: false, error: `Soldier not ready (current: ${soldier.status})` };
        }
        return { valid: true };
    };
    const handleStart = async () => {
        // Clear any previous errors
        setValidationError(null);
        setShowWarning(false);
        // Validate configuration
        const validation = validateConfig();
        if (!validation.valid) {
            setValidationError(validation.error || 'Invalid configuration');
            // Auto-hide error after 5 seconds
            setTimeout(() => setValidationError(null), 5000);
            return;
        }
        // Show warning for a moment
        setShowWarning(true);
        setTimeout(() => setShowWarning(false), 3000);
        setIsStarting(true);
        try {
            const response = await fetch(`/api/soldiers/${soldier.id}/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    capitalU: soldier.capitalU,
                    goalU: soldier.goalU,
                    reinvestPercent: soldier.reinvestPercent || 100,
                    accountId: soldier.accountId,
                    symbol: soldier.symbol
                })
            });
            if (response.ok) {
                // Update soldier status locally
                updateSoldier(soldier.id, { status: 'active', startedAt: new Date().toISOString() });
                // Log success with champion details
                const championInfo = typeof soldier.champion === 'string'
                    ? soldier.champion
                    : 'Custom Champion';
                console.log(`✅ Soldier ${soldier.id} started trading on ${soldier.symbol} with ${championInfo}`);
            }
            else {
                const error = await response.text();
                console.error('Failed to start soldier:', error);
                setValidationError(`Failed to start: ${error}`);
                setTimeout(() => setValidationError(null), 5000);
            }
        }
        catch (error) {
            console.error('Error starting soldier:', error);
            setValidationError('Network error. Check console for details.');
            setTimeout(() => setValidationError(null), 5000);
        }
        finally {
            setIsStarting(false);
        }
    };
    const handlePause = () => {
        send({
            type: 'soldierControl',
            data: {
                soldierId: soldier.id,
                action: soldier.status === 'paused' ? 'resume' : 'pause'
            }
        });
    };
    const handleStop = () => {
        if (confirm(`Stop soldier ${soldier.symbol}? This will close any open position.`)) {
            send({
                type: 'soldierControl',
                data: {
                    soldierId: soldier.id,
                    action: 'stop'
                }
            });
        }
    };
    const handleEditTemplate = () => {
        setIsTemplateEditorOpen(true);
    };
    const handleDelete = async () => {
        // Only allow deletion for READY or PAUSED soldiers
        if (soldier.status !== 'ready' && soldier.status !== 'paused') {
            setValidationError(`Cannot delete ${soldier.status} soldier. Stop it first.`);
            setTimeout(() => setValidationError(null), 5000);
            return;
        }
        if (!confirm(`Delete this soldier?\n\nSoldier: ${soldier.id}\nSymbol: ${soldier.symbol}\nStatus: ${soldier.status}\n\nThis action cannot be undone.`)) {
            return;
        }
        setIsDeleting(true);
        try {
            const response = await fetch(`/api/soldiers/${soldier.id}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' }
            });
            if (response.ok) {
                // Remove soldier from store
                removeSoldier(soldier.id);
                // Notify backend via WebSocket
                send({
                    type: 'soldierDeleted',
                    data: {
                        soldierId: soldier.id,
                        accountId: soldier.accountId
                    }
                });
                console.log(`🗑️ Soldier ${soldier.id} deleted by user`);
            }
            else {
                const error = await response.text();
                console.error('Failed to delete soldier:', error);
                setValidationError(`Failed to delete: ${error}`);
                setTimeout(() => setValidationError(null), 5000);
            }
        }
        catch (error) {
            console.error('Error deleting soldier:', error);
            setValidationError('Network error. Check console for details.');
            setTimeout(() => setValidationError(null), 5000);
        }
        finally {
            setIsDeleting(false);
        }
    };
    const handleSaveTemplate = async (updates) => {
        try {
            const response = await fetch(`/api/soldiers/${soldier.id}/template`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates)
            });
            if (response.ok) {
                console.log(`✅ Updated template for soldier ${soldier.id}`);
                // The WebSocket should send an update to refresh the UI
                send({
                    type: 'soldierControl',
                    data: {
                        soldierId: soldier.id,
                        action: 'refresh'
                    }
                });
            }
            else {
                console.error('Failed to update template');
            }
        }
        catch (error) {
            console.error('Error updating template:', error);
        }
    };
    // Format time elapsed
    const formatTimeElapsed = (timestamp) => {
        if (!timestamp)
            return '--';
        const elapsed = Date.now() - timestamp;
        const hours = Math.floor(elapsed / 3600000);
        const minutes = Math.floor((elapsed % 3600000) / 60000);
        if (hours > 0)
            return `${hours}h ${minutes}m`;
        return `${minutes}m`;
    };
    // Format time elapsed
    const formatTimeElapsed = (timestamp) => {
        if (!timestamp)
            return '--';
        const elapsed = Date.now() - timestamp;
        const hours = Math.floor(elapsed / 3600000);
        const minutes = Math.floor((elapsed % 3600000) / 60000);
        if (hours > 0)
            return `${hours}h ${minutes}m`;
        return `${minutes}m`;
    };
    _jsxs("div", { className: "flex items-center gap-4", children: [_jsx("div", { className: "text-xs text-neutral-500", children: accountName }), _jsxs("div", { className: "flex items-center gap-2", children: [_jsx("span", { className: "text-lg font-semibold", children: soldier.symbol }), soldier.direction && (_jsxs("div", { className: cn("flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium", soldier.direction === 'long'
                            ? 'bg-emerald-500/10 text-emerald-400'
                            : 'bg-red-500/10 text-red-400'), children: [soldier.direction === 'long' ? _jsx(TrendingUp, { size: 12 }) : _jsx(TrendingDown, { size: 12 }), soldier.direction.toUpperCase()] }))] })] });
    { /* Right: Status Badge */ }
    _jsx("div", { className: cn("px-2 py-1 rounded-full text-xs font-medium border", statusColor), children: soldier.status.toUpperCase() });
    div >
        { /* Metrics Row */}
        < div;
    className = "grid grid-cols-2 sm:grid-cols-4 gap-4 mb-3" >
        { /* Entry Time */}
        < div;
    className = "flex items-center gap-2" >
        (_jsx(Clock, { size: 14, className: "text-neutral-500" })
            ,
                _jsxs("div", { children: [_jsx("div", { className: "text-xs text-neutral-500", children: "Entry" }), _jsx("div", { className: "text-sm", children: soldier.status === 'ready' ? 'Not started' : formatTimeElapsed(soldier.entryTime) + ' ago' })] }));
    div >
        { /* P&L */}
        < div;
    className = "flex items-center gap-2" >
        (_jsx(DollarSign, { size: 14, className: "text-neutral-500" })
            ,
                _jsxs("div", { children: [_jsx("div", { className: "text-xs text-neutral-500", children: "P&L" }), _jsxs("div", { className: "text-sm flex items-center gap-2", children: [_jsxs("span", { className: pnlColor, children: [soldier.pnl >= 0 ? '+' : '', soldier.pnl.toFixed(2)] }), soldier.pnlPercent !== undefined && (_jsxs("span", { className: cn("text-xs", pnlPercentColor), children: ["(", soldier.pnlPercent >= 0 ? '+' : '', soldier.pnlPercent.toFixed(2), "%)"] }))] })] }));
    div >
        { /* Capital */}
        < div;
    className = "flex items-center gap-2" >
        (_jsx(DollarSign, { size: 14, className: "text-neutral-500" })
            ,
                _jsxs("div", { children: [_jsx("div", { className: "text-xs text-neutral-500", children: "Capital" }), _jsxs("div", { className: "text-sm", children: ["$", soldier.capitalU.toFixed(2)] })] }));
    div >
        { /* Goal Status */}
        < div;
    className = "flex items-center gap-2" >
        (_jsx(Target, { size: 14, className: "text-neutral-500" })
            ,
                _jsxs("div", { children: [_jsx("div", { className: "text-xs text-neutral-500", children: "Goal" }), _jsxs("div", { className: "text-sm", children: ["$", soldier.capitalU.toFixed(0), " / $", soldier.goalU || 100] })] }));
    div >
    ;
    div >
        { /* Champion Info */}
        < div;
    className = "mb-4" >
        (_jsx("div", { className: "text-xs text-neutral-500 mb-1", children: "Champion Strategy" })
            ,
                _jsx("div", { className: "text-sm font-mono bg-neutral-900 px-2 py-1 rounded", children: typeof soldier.champion === 'string'
                        ? soldier.champion
                        : soldier.champion && typeof soldier.champion === 'object'
                            ? 'Champion Loaded'
                            : 'Unknown' }));
    div >
        { /* Validation Warnings and Messages */};
    {
        soldier.status === 'ready' && (_jsxs("div", { className: "space-y-1 mb-3", children: [validationError && (_jsxs("div", { className: "flex items-center gap-2 text-xs text-red-400 p-2 bg-red-500/10 rounded", children: [_jsx(AlertCircle, { size: 12 }), validationError] })), showWarning && (_jsxs("div", { className: "flex items-center gap-2 text-xs text-yellow-400 p-2 bg-yellow-500/10 rounded", children: [_jsx(Info, { size: 12 }), "Starting this soldier will use current settings. Previous soldiers are not affected."] })), (!soldier.capitalU || soldier.capitalU < 1) && !validationError && (_jsxs("div", { className: "flex items-center gap-2 text-xs text-red-400", children: [_jsx(AlertCircle, { size: 12 }), "Invalid capital: Must be at least $1"] })), (!soldier.goalU || soldier.goalU <= soldier.capitalU) && !validationError && (_jsxs("div", { className: "flex items-center gap-2 text-xs text-red-400", children: [_jsx(AlertCircle, { size: 12 }), "Invalid goal: Must be greater than capital"] })), (!selectedAccountId || selectedAccountId === 'all') && !validationError && (_jsxs("div", { className: "flex items-center gap-2 text-xs text-yellow-400", children: [_jsx(AlertCircle, { size: 12 }), "Select an account to enable trading"] }))] }));
    }
    { /* Controls */ }
    _jsxs("div", { className: "flex gap-2 mt-4", children: [soldier.status === 'ready' ? (_jsxs("button", { onClick: handleStart, title: "Click to manually start trading for this soldier (current config only)", disabled: isStarting, className: cn("px-3 py-1.5 text-sm rounded flex items-center gap-1 shadow-sm transition-all", validateConfig().valid
                    ? "bg-emerald-500 text-white hover:bg-emerald-600"
                    : "bg-neutral-700 text-neutral-300 hover:bg-neutral-600 cursor-pointer"), children: [_jsx(PlayCircle, { size: 14 }), " ", isStarting ? 'Starting...' : 'Start Trading'] })) : (_jsx("button", { onClick: handlePause, className: "btn btn-sm flex items-center gap-1", disabled: soldier.status === 'idle' || soldier.status === 'stopped', children: soldier.status === 'paused' ? (_jsxs(_Fragment, { children: [_jsx(Play, { size: 14 }), " Resume"] })) : (_jsxs(_Fragment, { children: [_jsx(Pause, { size: 14 }), " Pause"] })) })), soldier.status !== 'ready' && soldier.status !== 'stopped' && (_jsxs("button", { onClick: handleStop, className: "btn btn-sm flex items-center gap-1 text-red-400", children: [_jsx(Square, { size: 14 }), " Stop"] })), _jsxs("button", { onClick: handleEditTemplate, className: "btn text-sm flex-1", title: "Edit capital configuration for this soldier", children: [_jsx(Settings, { size: 14 }), "Edit Template"] }), (soldier.status === 'ready' || soldier.status === 'paused') && (_jsxs("button", { onClick: handleDelete, disabled: isDeleting, title: "Delete this soldier permanently", className: "px-2 py-1 text-sm rounded bg-red-500/10 text-red-400 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1", children: [_jsx(Trash2, { size: 14 }), isDeleting ? 'Deleting...' : ''] }))] });
    { /* Template Editor Modal */ }
    _jsx(TemplateEditor, { soldier: soldier, isOpen: isTemplateEditorOpen, onClose: () => setIsTemplateEditorOpen(false), onSave: handleSaveTemplate });
    div >
    ;
}
