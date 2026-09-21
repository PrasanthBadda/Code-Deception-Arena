'use strict';

/**
 * Normalized judging vocabulary.
 *
 * The rest of the game only ever deals with these values. Provider specific
 * status codes (Judge0 status ids, HTTP failures, ...) are mapped inside the
 * provider adapter so that swapping the execution backend does not ripple out.
 */

/** Final verdict for a submission. */
const VERDICT = {
    ACCEPTED: 'ACCEPTED',
    WRONG_ANSWER: 'WRONG_ANSWER',
    COMPILE_ERROR: 'COMPILE_ERROR',
    RUNTIME_ERROR: 'RUNTIME_ERROR',
    TIME_LIMIT_EXCEEDED: 'TIME_LIMIT_EXCEEDED',
    MEMORY_LIMIT_EXCEEDED: 'MEMORY_LIMIT_EXCEEDED',
    SERVICE_ERROR: 'SERVICE_ERROR',

    // Rejections that never involve running code. These are deliberately NOT
    // acceptance states so an unsupported language can never pass by accident.
    UNSUPPORTED_LANGUAGE: 'UNSUPPORTED_LANGUAGE',
    INVALID_REQUEST: 'INVALID_REQUEST',
    RATE_LIMITED: 'RATE_LIMITED'
};

/**
 * Outcome of *running* a program, before we look at whether the output is right.
 * COMPLETED means "the process ran to completion"; correctness is decided by
 * output comparison in the judge service.
 */
const EXEC_STATUS = {
    COMPLETED: 'COMPLETED',
    COMPILE_ERROR: 'COMPILE_ERROR',
    RUNTIME_ERROR: 'RUNTIME_ERROR',
    TIME_LIMIT_EXCEEDED: 'TIME_LIMIT_EXCEEDED',
    MEMORY_LIMIT_EXCEEDED: 'MEMORY_LIMIT_EXCEEDED',
    SERVICE_ERROR: 'SERVICE_ERROR'
};

/** Human readable labels for the UI. */
const VERDICT_LABEL = {
    ACCEPTED: 'Accepted',
    WRONG_ANSWER: 'Wrong Answer',
    COMPILE_ERROR: 'Compilation Error',
    RUNTIME_ERROR: 'Runtime Error',
    TIME_LIMIT_EXCEEDED: 'Time Limit Exceeded',
    MEMORY_LIMIT_EXCEEDED: 'Memory Limit Exceeded',
    SERVICE_ERROR: 'Service Error',
    UNSUPPORTED_LANGUAGE: 'Language Not Supported Yet',
    INVALID_REQUEST: 'Invalid Request',
    RATE_LIMITED: 'Slow Down'
};

/** A verdict that means "the code ran and produced the required results". */
function isAccepted(verdict) {
    return verdict === VERDICT.ACCEPTED;
}

/**
 * True when the program executed and produced output we could compare
 * (i.e. it neither failed to start nor blew a limit). Used by the imposter rule:
 * code that crashes is not a valid "subtle corruption".
 */
function didExecuteCleanly(verdict) {
    return verdict === VERDICT.ACCEPTED || verdict === VERDICT.WRONG_ANSWER;
}

/** Map a raw execution status onto the verdict used when we cannot compare output. */
function verdictFromExecStatus(execStatus) {
    switch (execStatus) {
        case EXEC_STATUS.COMPILE_ERROR:
            return VERDICT.COMPILE_ERROR;
        case EXEC_STATUS.RUNTIME_ERROR:
            return VERDICT.RUNTIME_ERROR;
        case EXEC_STATUS.TIME_LIMIT_EXCEEDED:
            return VERDICT.TIME_LIMIT_EXCEEDED;
        case EXEC_STATUS.MEMORY_LIMIT_EXCEEDED:
            return VERDICT.MEMORY_LIMIT_EXCEEDED;
        case EXEC_STATUS.SERVICE_ERROR:
            return VERDICT.SERVICE_ERROR;
        default:
            return VERDICT.SERVICE_ERROR;
    }
}

module.exports = {
    VERDICT,
    EXEC_STATUS,
    VERDICT_LABEL,
    isAccepted,
    didExecuteCleanly,
    verdictFromExecStatus
};
