# Security

This bridge reads local T3 status metadata and sends minimal messages to the local Antigravity Pet HTTP API. It never writes to the T3 database or sends prompts. The portable adaptation reads/writes only its own `.t3-pet-bridge` data, keeps Settings fully local and offline (no Community, Updates, GitHub Star, or external network calls), and disables upstream Surprise Agent generation (`agy`/`gemini` CLIs and `.antigravity-pet` are not used). Repeat launches are scoped to the selected port with a named mutex; Exit closes only this overlay, Settings panel/server, and its own observer.

Do not expose the pet's local HTTP port publicly. Do not upload databases, logs, tokens, or identifiable project details in bug reports. If you find a vulnerability, use GitHub's private security reporting feature if available, or open a minimal issue without private information.
