"""Reproducible native ALFWorld goals for all experiment modes."""
import random

from alfworld.agents.utils import misc


TEMPLATE_SEED = 42


def task_instruction(traj_data):
    """Choose a template by trial ID, independently of task order or retries."""
    # ALFWorld 0.4.2 uses random.choice and takes no RNG argument. This runs
    # once per dedicated world process, before THOR or its threads start.
    state = random.getstate()
    try:
        random.seed(f"{TEMPLATE_SEED}:{traj_data['task_id']}")
        return misc.get_templated_task_desc(traj_data)
    finally:
        random.setstate(state)
