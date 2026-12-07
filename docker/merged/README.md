# EmbodyRSI + vLLM (Linux x86-64)

The merged image uses the local NVIDIA vLLM base and adds the Oracle runtime. See sources.txt for the exact source image IDs. It contains the ALFWorld scenes and THOR binary. Project code, .env, credentials, model weights and results stay outside the image.

From the project root, with an unused GPU and a local Qwen3.5-9B cache:

    GPU=2 bash docker/merged/run-merged.sh smoke

This runs the two-step smoke test in the mode specified by .env (train, full or fixed). Set MODEL_DIR to override the Hugging Face snapshot and RUNS_PATH to choose an output directory. Use run instead of smoke for the configured experiment. Keep both agent URLs at http://localhost:8000/v1 and the model name Qwen/Qwen3.5-9B. Only online runs mount the SwanLab key and use bridge networking.

To move the image, copy the tar and its checksum together and run from the directory containing both:

    sha256sum -c embodyrsi-oracle-vllm-0.29.0.tar.sha256
    docker load -i embodyrsi-oracle-vllm-0.29.0.tar

Rebuild only with the matching local source images:

    cd docker/merged
    docker image inspect --format '{{.Id}} {{.RepoTags}}' embodyrsi:oracle vllm/vllm-openai:latest | diff - sources.txt
    DOCKER_BUILDKIT=1 docker build --pull=false --network=none -t embodyrsi:oracle-vllm-0.29.0 .

The default command is bash. Inside the container, python runs Python 3.11 for ALFWorld, python3 runs Python 3.12 for vLLM. The command embody-stack smoke starts vLLM on loopback, waits for readiness, runs the agent test and stops the server. The command embody offline tests THOR alone. The vllm CLI remains available independently.

On managed compute, provide /app/src, /app/prompts, /app/.env, writable /app/runs, and MODEL_PATH pointing to the mounted weights. Use a compatible NVIDIA runtime, shared memory, and the permissions for the project's chroot and seccomp tool isolation. The Docker helper shows the two /dev/null mappings. Verify platform permissions before running there.
