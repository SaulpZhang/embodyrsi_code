The `instruction` field defines the task goal and takes precedence over all other descriptions. If a plan, skill, memory, or CTA suggestion conflicts with `instruction`, always follow `instruction`.
The task succeeds only when the latest executed `alfworld_action` returns `won=true`. If `won` is false or missing, do not declare success, even if `action_success` or `done` is true.
