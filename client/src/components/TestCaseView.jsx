import React, { useState } from 'react';
import { FaCode, FaChevronDown, FaChevronUp, FaCheckCircle, FaTimesCircle, FaFlask } from 'react-icons/fa';

/**
 * Format a JavaScript value into a human-readable string with clean spacing.
 * Arrays: [-1, 0, 3, 5, 9, 12]
 * Strings: "anagram"
 * Numbers / Booleans: 9, true
 */
function formatValue(value) {
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        return `[${value.map(item => formatValue(item)).join(', ')}]`;
    }
    if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch (e) { return String(value); }
    }
    return String(value);
}

/**
 * Resolve parameter arguments for display.
 * Uses pre-formatted test.args if present, otherwise dynamically parses test.input
 * using parameters metadata.
 */
function resolveClientArgs(test, taskParameters = []) {
    if (Array.isArray(test?.args) && test.args.length > 0) {
        return test.args;
    }
    if (!test?.input) return [];

    let parsedArgs = [];
    try {
        const raw = typeof test.input === 'string' ? JSON.parse(test.input) : test.input;
        parsedArgs = Array.isArray(raw) ? raw : [raw];
    } catch (e) {
        return [{ name: 'input', value: String(test.input) }];
    }

    return parsedArgs.map((val, idx) => {
        const paramMeta = taskParameters[idx] || {};
        return {
            name: paramMeta.name || `arg${idx + 1}`,
            type: paramMeta.type || (Array.isArray(val) ? 'array' : typeof val),
            value: formatValue(val)
        };
    });
}

/**
 * Renders a single test case with explicit parameter breakdown (name = value).
 */
export function TestCaseCard({ test, index, parameters = [], showResult = false }) {
    const args = resolveClientArgs(test, parameters);

    const expectedVal = test?.expected?.value ?? (
        typeof test?.expectedOutput === 'string' ? test.expectedOutput : formatValue(test?.expectedOutput)
    ) ?? '—';
    const expectedType = test?.expected?.type;

    const actualVal = test?.actual?.value ?? (
        test?.actualOutput !== undefined ? formatValue(test.actualOutput) : '—'
    );
    const actualType = test?.actual?.type;
    const passed = test?.passed;
    const error = test?.error;

    return (
        <div className={`p-3 rounded-lg border text-xs font-mono transition-all ${
            showResult 
                ? (passed 
                    ? 'bg-green-950/20 border-green-500/30 text-gray-200' 
                    : 'bg-red-950/20 border-red-500/30 text-gray-200')
                : 'bg-dark-800/90 border-dark-600/80 text-gray-200'
        }`}>
            {/* Header */}
            <div className="flex items-center justify-between mb-2.5 pb-1.5 border-b border-dark-700/60">
                <div className="flex items-center gap-2">
                    <span className="font-bold text-[11px] uppercase tracking-wider text-gray-400">
                        Test Case {index + 1}
                    </span>
                </div>
                {showResult && (
                    <span className={`px-2 py-0.5 rounded text-[10px] uppercase font-black tracking-widest flex items-center gap-1.5 ${
                        passed 
                            ? 'bg-green-500/20 text-green-400 border border-green-500/40' 
                            : 'bg-red-500/20 text-red-400 border border-red-500/40'
                    }`}>
                        {passed ? <><FaCheckCircle /> Passed</> : <><FaTimesCircle /> Failed</>}
                    </span>
                )}
            </div>

            {/* Parameter Breakdown (e.g. nums = [-1, 0, 3, 5, 9, 12]) */}
            <div className="space-y-1.5 mb-3">
                {args.length > 0 ? (
                    args.map((arg, idx) => (
                        <div key={idx} className="bg-black/50 p-2 rounded border border-dark-700/60 flex flex-wrap items-baseline gap-1.5 font-mono text-[11px]">
                            <span className="text-primary-300 font-bold">{arg.name}</span>
                            {arg.type && <span className="text-gray-500 text-[10px]">({arg.type})</span>}
                            <span className="text-gray-400 font-bold">=</span>
                            <span className="text-white font-mono break-all font-semibold">{arg.value}</span>
                        </div>
                    ))
                ) : (
                    <div className="bg-black/50 p-2 rounded border border-dark-700/60 text-gray-400 break-all text-[11px]">
                        {test?.input || '()'}
                    </div>
                )}
            </div>

            {/* Expected & Actual Outputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-dark-700/40">
                <div className="bg-black/50 p-2 rounded border border-dark-700/60">
                    <div className="flex items-center justify-between text-[10px] text-gray-400 font-semibold mb-0.5">
                        <span>Expected Output</span>
                        {expectedType && <span className="text-gray-500 text-[9px]">{expectedType}</span>}
                    </div>
                    <div className="text-green-400 font-mono break-all font-semibold text-[11px]">{expectedVal}</div>
                </div>
                
                {showResult && (
                    <div className="bg-black/50 p-2 rounded border border-dark-700/60">
                        <div className="flex items-center justify-between text-[10px] text-gray-400 font-semibold mb-0.5">
                            <span>Actual Output</span>
                            {!error && actualType && <span className="text-gray-500 text-[9px]">{actualType}</span>}
                        </div>
                        <div className={`font-mono break-all font-semibold text-[11px] ${passed ? 'text-green-400' : 'text-red-400'}`}>
                            {error ? `Runtime Error: ${error}` : actualVal}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

/**
 * Collapsible Problem Details & Sample Test Cases Panel displayed above the editor.
 */
export function TaskDetailsPanel({ activeTask }) {
    const [isExpanded, setIsExpanded] = useState(true);
    const execution = activeTask?.execution;
    const sampleTests = execution?.sampleTests || [];
    const parameters = execution?.parameters || activeTask?.parameters || [];
    const signature = execution?.signature || (activeTask?.functionName ? `${activeTask.functionName}(...)` : null);

    return (
        <div className="bg-dark-950 border-b border-dark-700 text-xs">
            {/* Header bar */}
            <div 
                className="px-4 py-2 bg-dark-900/90 hover:bg-dark-900 cursor-pointer flex items-center justify-between transition-colors border-b border-dark-800"
                onClick={() => setIsExpanded(!isExpanded)}
            >
                <div className="flex items-center gap-2 overflow-hidden">
                    <FaCode className="text-primary-400 shrink-0" />
                    <span className="font-bold text-gray-200 truncate">{activeTask.title}</span>
                    {signature && (
                        <span className="font-mono text-[11px] text-primary-300 bg-primary-950/60 border border-primary-800/40 px-2 py-0.5 rounded truncate">
                            {signature}
                        </span>
                    )}
                </div>
                <button className="text-gray-400 hover:text-white p-1 text-xs shrink-0 flex items-center gap-1 font-semibold">
                    <span className="text-[10px] uppercase text-gray-400">{isExpanded ? 'Hide Details' : 'Show Details'}</span>
                    {isExpanded ? <FaChevronUp /> : <FaChevronDown />}
                </button>
            </div>

            {/* Expandable Body */}
            {isExpanded && (
                <div className="p-4 space-y-3 max-h-60 overflow-y-auto bg-dark-950/90">
                    {/* Description */}
                    <div>
                        <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mb-1">Problem Description</div>
                        <div className="text-gray-200 text-xs leading-relaxed font-sans bg-black/40 p-2.5 rounded border border-dark-800">
                            {activeTask.crewmateObjective || activeTask.description || 'No description provided.'}
                        </div>
                    </div>

                    {/* Sample Test Cases */}
                    {sampleTests.length > 0 && (
                        <div>
                            <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                <FaFlask className="text-accent" />
                                <span>Sample Test Cases ({sampleTests.length})</span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {sampleTests.map((test, idx) => (
                                    <TestCaseCard key={idx} test={test} index={idx} parameters={parameters} showResult={false} />
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

export default TestCaseCard;
