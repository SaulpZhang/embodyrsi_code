The `task.instruction` field defines the task goal. If any other description, plan, skill, memory, or proposal conflicts with it, always follow `task.instruction`.
The task succeeds only when the latest executed `alfworld_action` returns `won=true`. Check `current_state.won` during review. If `won` is false or missing, do not declare success or advise stopping.
