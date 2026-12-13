// Task queue panel (v1.3). Master sees the line, can add work, and starts or
// halts the run. Sequentially executed by the runner, never two at once.
import React, { useCallback, useEffect, useState } from 'react';
import type { TaskWire } from '../bridge.js';

const STATUS_LABEL: Record<TaskWire['status'], string> = {
  queued: 'queued',
  running: 'running',
  done: 'done',
  failed: 'failed',
};

export function Tasks(): React.ReactElement {
  const [tasks, setTasks] = useState<TaskWire[]>([]);
  const [running, setRunning] = useState(false);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await window.fairy.tasks.list();
      if (res.ok) {
        setTasks(res.tasks);
        setRunning(res.running === true);
      } else {
        setError(res.error ?? 'queue unavailable');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'queue unavailable');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const off = window.fairy.tasks.onChange(() => { void refresh(); });
    return off;
  }, [refresh]);

  const add = async (): Promise<void> => {
    if (title.trim() === '') return;
    const res = await window.fairy.tasks.add(title, detail);
    if (res.ok) {
      setTitle('');
      setDetail('');
      setError(null);
      await refresh();
    } else {
      setError(res.error ?? 'could not add the task');
    }
  };

  const queued = tasks.filter(t => t.status === 'queued' || t.status === 'running').length;

  return (
    <div className="f-tasks">
      <div className="f-heading" style={{ marginTop: 0 }}>Task queue</div>
      <p className="f-tasks-note">
        One task at a time, in order. A failed task halts the run instead of burning the route.
        Fairy can add to this queue herself with the task tool.
      </p>

      <form
        className="f-task-form"
        onSubmit={(e) => { e.preventDefault(); void add(); }}
      >
        <input
          className="f-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What needs doing"
          aria-label="Task title"
          maxLength={200}
        />
        <textarea
          className="f-input f-task-detail"
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="Optional detail for Fairy"
          aria-label="Task detail"
          rows={2}
          maxLength={2000}
        />
        <div className="f-task-actions">
          <button type="submit" className="f-btn" disabled={title.trim() === ''}>Queue task</button>
          <button
            type="button"
            className="f-btn"
            onClick={() => { void (running ? window.fairy.tasks.stop() : window.fairy.tasks.start()).then(refresh); }}
            disabled={running ? false : queued === 0}
          >
            {running ? 'Stop queue' : 'Run queue'}
          </button>
          <span className="f-label">{queued} waiting · {running ? 'runner active' : 'runner idle'}</span>
        </div>
      </form>

      {error !== null && <div className="f-browser-error" role="alert">{error}</div>}

      {tasks.length === 0 ? (
        <p className="f-tasks-empty">The line is empty. Everything Fairy does for you will land here.</p>
      ) : (
        <ol className="f-task-list">
          {tasks.map(task => (
            <li key={task.id} data-status={task.status}>
              <span className="f-task-id">#{task.id}</span>
              <div className="f-task-body">
                <b>{task.title}</b>
                {task.detail !== '' && <small>{task.detail}</small>}
                {task.result !== null && task.result !== '' && <small className="f-task-result">{task.result}</small>}
                {task.error !== null && <small className="f-task-error">{task.error}</small>}
              </div>
              <span className="f-task-status">{STATUS_LABEL[task.status]}</span>
              <span className="f-task-tools">
                {(task.status === 'failed' || task.status === 'done') && (
                  <button type="button" className="f-btn" onClick={() => { void window.fairy.tasks.rerun(task.id).then(refresh); }}>
                    requeue
                  </button>
                )}
                {task.status !== 'running' && (
                  <button type="button" className="f-btn" aria-label={`Remove task ${task.id}`} onClick={() => { void window.fairy.tasks.remove(task.id).then(refresh); }}>
                    ✕
                  </button>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
