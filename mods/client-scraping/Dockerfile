# Java with a display that exists only in memory and OpenGL done by the processor (Mesa).
FROM ghcr.io/pelican-eggs/yolks:java_25
USER root
RUN apt-get update && apt-get install -y --no-install-recommends xvfb libgl1-mesa-dri libglx-mesa0 libgl1 libegl1 libxcursor1 libxi6 libxinerama1 libxrandr2 libxkbcommon0 && rm -rf /var/lib/apt/lists/*
