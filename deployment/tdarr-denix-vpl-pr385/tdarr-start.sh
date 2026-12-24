#!/bin/bash

echo "=== Enhanced Tdarr Container Starting ==="
echo "$(date): Initializing hardware and starting Tdarr with enhanced FFmpeg features..."

# Validate TDARR_MODE environment variable is set
if [ -z "$TDARR_MODE" ]; then
    echo ""
    echo "❌ ERROR: TDARR_MODE environment variable is required but not set!"
    echo ""
    echo "Please set TDARR_MODE to one of the following values:"
    echo "  - server  (run Tdarr Server only)"
    echo "  - node    (run Tdarr Node only)"
    echo "  - both    (run both Server and Node)"
    echo ""
    echo "Example usage:"
    echo "  docker run -e TDARR_MODE=node ..."
    echo "  docker run -e TDARR_MODE=server ..."
    echo "  docker run -e TDARR_MODE=both ..."
    echo ""
    echo "Container startup aborted."
    exit 1
fi

# Validate TDARR_MODE has a valid value
case "$TDARR_MODE" in
    "server"|"node"|"both")
        echo "✅ TDARR_MODE validation passed: $TDARR_MODE"
        ;;
    *)
        echo ""
        echo "❌ ERROR: Invalid TDARR_MODE value: $TDARR_MODE"
        echo ""
        echo "Valid values are:"
        echo "  - server  (run Tdarr Server only)"
        echo "  - node    (run Tdarr Node only)"
        echo "  - both    (run both Server and Node)"
        echo ""
        echo "Current value: $TDARR_MODE"
        echo "Container startup aborted."
        exit 1
        ;;
esac

# Set default for persistent Python virtual environment
PYTHON_PERSISTENT_VENV=${PYTHON_PERSISTENT_VENV:-false}

echo "Persistent Python virtual environment: $PYTHON_PERSISTENT_VENV"

# Set default values for optional features
ENABLE_TDARR_EXPORTER=${ENABLE_TDARR_EXPORTER:-false}

# Tdarr Exporter configuration variables (only used if ENABLE_TDARR_EXPORTER=true)
TDARR_EXPORTER_API_KEY=${TDARR_EXPORTER_API_KEY:-""}
TDARR_EXPORTER_HTTP_MAX_CONCURRENCY=${TDARR_EXPORTER_HTTP_MAX_CONCURRENCY:-3}
TDARR_EXPORTER_LOG_LEVEL=${TDARR_EXPORTER_LOG_LEVEL:-"info"}
TDARR_EXPORTER_PROMETHEUS_PATH=${TDARR_EXPORTER_PROMETHEUS_PATH:-"/metrics"}
TDARR_EXPORTER_PROMETHEUS_PORT=${TDARR_EXPORTER_PROMETHEUS_PORT:-9090}
TDARR_EXPORTER_URL=${TDARR_EXPORTER_URL:-"http://localhost:8265"}
TDARR_EXPORTER_VERIFY_SSL=${TDARR_EXPORTER_VERIFY_SSL:-true}

echo ""
echo "=== TDARR MODE CONFIGURATION ==="
echo "Environment variable TDARR_MODE: $TDARR_MODE"
echo "Tdarr Exporter enabled: $ENABLE_TDARR_EXPORTER"
if [ "$ENABLE_TDARR_EXPORTER" = "true" ]; then
    echo "Exporter configuration:"
    echo "  - Prometheus port: $TDARR_EXPORTER_PROMETHEUS_PORT"
    echo "  - Prometheus path: $TDARR_EXPORTER_PROMETHEUS_PATH"
    echo "  - Tdarr URL: $TDARR_EXPORTER_URL"
    echo "  - Log level: $TDARR_EXPORTER_LOG_LEVEL"
    echo "  - HTTP concurrency: $TDARR_EXPORTER_HTTP_MAX_CONCURRENCY"
    echo "  - Verify SSL: $TDARR_EXPORTER_VERIFY_SSL"
    if [ -n "$TDARR_EXPORTER_API_KEY" ]; then
        echo "  - API key: ***configured***"
    else
        echo "  - API key: not set"
    fi
fi

# Handle different modes
case "$TDARR_MODE" in
    "server")
        echo "$(date): ✅ Starting in SERVER ONLY mode"
        echo "  - Tdarr Server: ENABLED"
        echo "  - Tdarr Node: DISABLED"
        ENABLE_SERVER=true
        DISABLE_NODE=true
        ;;
    "both")
        echo "$(date): ✅ Starting in SERVER + NODE mode"
        echo "  - Tdarr Server: ENABLED"
        echo "  - Tdarr Node: ENABLED"
        ENABLE_SERVER=true
        DISABLE_NODE=false
        ;;
    "node")
        echo "$(date): ✅ Starting in NODE ONLY mode"
        echo "  - Tdarr Server: DISABLED"
        echo "  - Tdarr Node: ENABLED"
        ENABLE_SERVER=false
        DISABLE_NODE=false
        ;;
esac
echo "================================"
echo ""

# Validate Exporter configuration
if [ "$ENABLE_TDARR_EXPORTER" = "true" ]; then
    if [ "$ENABLE_SERVER" != "true" ]; then
        echo ""
        echo "⚠️ WARNING: Tdarr Exporter is enabled but Tdarr Server is not running!"
        echo "    The exporter requires the Tdarr Server API to function properly."
        echo "    Current mode: $TDARR_MODE (Server disabled)"
        echo "    Recommendation: Use TDARR_MODE=server or TDARR_MODE=both"
        echo ""
        echo "Disabling Tdarr Exporter automatically..."
        ENABLE_TDARR_EXPORTER=false
    fi
fi

# Run your custom hardware/software check script
echo "$(date): Running custom hardware/software check..."
/usr/local/bin/check-hw-sw.sh

# Create necessary directories and set permissions
mkdir -p /app/configs /app/logs /app/server
chmod 777 /app/configs /app/logs /app/server 2>/dev/null || true

# Set umask so new files are created with 777 permissions
umask 000

cd /app

# Check if both are disabled
if [ "$ENABLE_SERVER" != "true" ] && [ "$DISABLE_NODE" = "true" ]; then
    echo "ERROR: Both server and node are disabled. Nothing to run!"
    exit 1
fi

echo "$(date): Enhanced hardware and feature check complete. Starting Tdarr services..."

# Create/Update default Server config if enabled
if [ "$ENABLE_SERVER" = "true" ]; then
    echo "$(date): Configuring Tdarr Server..."
    mkdir -p /app/configs
    
    if [ -f /app/configs/Tdarr_Server_Config.json ]; then
        echo "$(date): ℹ️  Existing Server config found - updating application paths"
        # Update existing config with correct paths using jq
        if command -v jq >/dev/null 2>&1; then
            jq '.handbrakePath = "HandBrakeCLI" |
                .ffmpegPath = "ffmpeg" |
                .ffprobePath = "ffprobe" |
                .mediainfoPath = "mediainfo" |
                .exiftoolPath = "exiftool" |
                .mkvpropeditPath = "mkvpropedit" |
                .ccextractorPath = "ccextractor"' \
                /app/configs/Tdarr_Server_Config.json > /app/configs/Tdarr_Server_Config.json.tmp && \
                mv /app/configs/Tdarr_Server_Config.json.tmp /app/configs/Tdarr_Server_Config.json
            echo "$(date): ✅ Server config paths updated"
        else
            echo "$(date): ⚠️  jq not found - cannot update existing config, using as-is"
        fi
    else
        echo "$(date): Creating default Server config"
        cat > /app/configs/Tdarr_Server_Config.json << 'EOF'
{
  "serverPort": "8266",
  "webUIPort": "8265",
  "serverIP": "0.0.0.0",
  "serverBindIP": false,
  "serverDualStack": false,
  "handbrakePath": "HandBrakeCLI",
  "ffmpegPath": "ffmpeg",
  "logLevel": "INFO",
  "mkvpropeditPath": "mkvpropedit",
  "ccextractorPath": "ccextractor",
  "openBrowser": false,
  "cronPluginUpdate": "",
  "auth": false,
  "authSecretKey": "tsec_baf7a38fbac56fda55efc0d15b612786d393baeda5e39a804fb11d65db634a19",
  "maxLogSizeMB": 10,
  "seededApiKey": "",
  "ffprobePath": "ffprobe",
  "exiftoolPath": "exiftool",
  "mediainfoPath": "mediainfo"
}
EOF
        echo "$(date): ✅ Default Server config created"
    fi
    chmod 777 /app/configs/Tdarr_Server_Config.json
fi

# Start server if enabled
if [ "$ENABLE_SERVER" = "true" ]; then
    echo "$(date): Starting Tdarr Server..."
    SERVER_STD_LOG="/app/logs/Tdarr_Server_Std.log"
    SERVER_STD_LOG_MAX_BYTES="${SERVER_STD_LOG_MAX_BYTES:-20971520}" # 20 MB
    if [ -f "$SERVER_STD_LOG" ]; then
        LOG_SIZE=$(stat -c%s "$SERVER_STD_LOG" 2>/dev/null || wc -c < "$SERVER_STD_LOG" 2>/dev/null || echo 0)
        if [ "${LOG_SIZE:-0}" -gt "$SERVER_STD_LOG_MAX_BYTES" ]; then
            mv -f "$SERVER_STD_LOG" "${SERVER_STD_LOG}.1"
            chmod 666 "${SERVER_STD_LOG}.1" 2>/dev/null || true
        fi
    fi
    export RUST_BACKTRACE="${RUST_BACKTRACE:-1}"
    printf '=== [%s] Starting Tdarr_Server (RUST_BACKTRACE=%s) ===\n' "$(date -Iseconds)" "$RUST_BACKTRACE" >> "$SERVER_STD_LOG"
    chmod 666 "$SERVER_STD_LOG" 2>/dev/null || true
    cd Tdarr_Server
    (
        _child_pid=""
        trap 'if [ -n "$_child_pid" ]; then kill -TERM "$_child_pid" 2>/dev/null || true; wait "$_child_pid" 2>/dev/null || true; fi' TERM INT HUP
        ./Tdarr_Server >> "$SERVER_STD_LOG" 2>&1 &
        _child_pid=$!
        wait "$_child_pid"
        _exit_code=$?
        _msg="=== [$(date -Iseconds)] Tdarr_Server (PID $_child_pid) exited with code $_exit_code ==="
        printf '%s\n' "$_msg" >> "$SERVER_STD_LOG"
        printf '%s\n' "$_msg"
        exit "$_exit_code"
    ) &
    SERVER_PID=$!
    echo "$(date): Server started with wrapper PID: $SERVER_PID (stdout/stderr -> $SERVER_STD_LOG, RUST_BACKTRACE=$RUST_BACKTRACE)"
    cd ..
    
    # Wait for server to initialize before starting exporter
    if [ "$ENABLE_TDARR_EXPORTER" = "true" ] || [ "$DISABLE_NODE" != "true" ]; then
        sleep 10
    fi
fi

# Start Tdarr Exporter if enabled and server is running
if [ "$ENABLE_TDARR_EXPORTER" = "true" ] && [ "$ENABLE_SERVER" = "true" ]; then
    echo "$(date): Starting Tdarr Exporter..."
    cd Tdarr_Exporter
    
    # Build exporter command with all available options
    EXPORTER_CMD="./tdarr-exporter"
    EXPORTER_CMD="$EXPORTER_CMD -prometheus_port $TDARR_EXPORTER_PROMETHEUS_PORT"
    EXPORTER_CMD="$EXPORTER_CMD -prometheus_path $TDARR_EXPORTER_PROMETHEUS_PATH"
    EXPORTER_CMD="$EXPORTER_CMD -url $TDARR_EXPORTER_URL"
    EXPORTER_CMD="$EXPORTER_CMD -log_level $TDARR_EXPORTER_LOG_LEVEL"
    EXPORTER_CMD="$EXPORTER_CMD -http_max_concurrency $TDARR_EXPORTER_HTTP_MAX_CONCURRENCY"
    
    # Add API key if provided
    if [ -n "$TDARR_EXPORTER_API_KEY" ]; then
        EXPORTER_CMD="$EXPORTER_CMD -api_key $TDARR_EXPORTER_API_KEY"
    fi
    
    # Add SSL verification flag (only if false, since default is true)
    if [ "$TDARR_EXPORTER_VERIFY_SSL" = "false" ]; then
        EXPORTER_CMD="$EXPORTER_CMD -verify_ssl=false"
    fi
    
    # Start the exporter with all configured options
    eval "$EXPORTER_CMD" &
    EXPORTER_PID=$!
    echo "$(date): Tdarr Exporter started with PID: $EXPORTER_PID on port $TDARR_EXPORTER_PROMETHEUS_PORT"
    cd ..
    
    # Brief pause before starting node if needed
    if [ "$DISABLE_NODE" != "true" ]; then
        sleep 3
    fi
fi

# Create persistent Python virtual environment if requested
if [ "$PYTHON_PERSISTENT_VENV" = "true" ]; then
    echo "$(date): Setting up persistent Python virtual environment..."
    
    # Validate that /pyvenv is properly mounted as a volume
    echo "$(date): Validating /pyvenv volume mount..."
    
    # Check if /pyvenv is a mountpoint
    if ! mountpoint -q /pyvenv 2>/dev/null; then
        echo ""
        echo "❌ ERROR: /pyvenv is not mounted as a volume!"
        echo "$(date): Persistent Python venv requires /pyvenv to be mounted as a volume"
        echo "Please check your volume mapping and ensure /pyvenv is properly mounted"
        echo "Container startup aborted."
        exit 1
    fi
    
    # Test write permissions
    if ! touch /pyvenv/.write_test 2>/dev/null; then
        echo ""
        echo "❌ ERROR: /pyvenv volume is not writable!"
        echo "$(date): Cannot write to /pyvenv volume - check permissions"
        echo "Please ensure the mounted volume has proper read/write permissions"
        echo "Container startup aborted."
        exit 1
    fi
    rm -f /pyvenv/.write_test 2>/dev/null || true
    
    echo "$(date): ✅ Volume validation passed"
    
    # Check if venv already exists and is valid
    if [ -f "/pyvenv/bin/activate" ] && [ -f "/pyvenv/pyvenv.cfg" ]; then
        echo "$(date): Existing virtual environment found at /pyvenv"
        
        # Test if existing venv is functional
        if /pyvenv/bin/python -c "import sys; print('Python', sys.version)" >/dev/null 2>&1; then
            echo "$(date): Existing venv is functional - using it"
        else
            echo "$(date): Existing venv appears corrupted - recreating"
            rm -rf /pyvenv/* 2>/dev/null || true
            python3 -m venv /pyvenv
        fi
    else
        echo "$(date): Creating new virtual environment at /pyvenv"
        # Clear any partial/corrupted files
        rm -rf /pyvenv/* 2>/dev/null || true
        python3 -m venv /pyvenv
    fi
    
    # Ensure proper permissions
    chmod -R 755 /pyvenv 2>/dev/null || true
    
    # Update PATH to include venv
    export PATH="/pyvenv/bin:$PATH"
    
    # Update shell profile for interactive use
    echo 'export PATH="/pyvenv/bin:$PATH"' >> /etc/bash.bashrc
    echo 'source /pyvenv/bin/activate' >> /etc/bash.bashrc
    
    # Install/upgrade pip and setuptools in the venv
    /pyvenv/bin/python -m pip install --upgrade pip setuptools >/dev/null 2>&1 || true
    
    echo "$(date): Persistent Python virtual environment ready at /pyvenv"
    echo "Users can now: pip install package-name"
    echo "pipx is also available globally for isolated tool installation"
fi

# Create/Update default Node config if not disabled
if [ "$DISABLE_NODE" != "true" ]; then
    echo "$(date): Configuring Tdarr Node..."
    mkdir -p /app/configs
    
    # Determine serverIP based on mode
    if [ "$ENABLE_SERVER" = "true" ]; then
        NODE_SERVER_IP="0.0.0.0"
        echo "$(date): Node will connect to local Server (both mode)"
    else
        NODE_SERVER_IP=""
        echo "$(date): Node-only mode (configure serverIP via Tdarr UI)"
    fi
    
    if [ -f /app/configs/Tdarr_Node_Config.json ]; then
        echo "$(date): ℹ️  Existing Node config found - updating application paths"
        # Update existing config with correct paths using jq
        if command -v jq >/dev/null 2>&1; then
            # Build jq command - always update paths, conditionally update serverIP
            JQ_CMD='.handbrakePath = "HandBrakeCLI" |
                    .ffmpegPath = "ffmpeg" |
                    .ffprobePath = "ffprobe" |
                    .mediainfoPath = "mediainfo" |
                    .exiftoolPath = "exiftool" |
                    .mkvpropeditPath = "mkvpropedit"'
            
            # Force serverIP to localhost if in "both" mode
            if [ "$ENABLE_SERVER" = "true" ]; then
                JQ_CMD="$JQ_CMD | .serverIP = \"$NODE_SERVER_IP\""
                echo "$(date): ℹ️  Forcing Node serverIP to $NODE_SERVER_IP (both mode)"
            fi
            
            jq "$JQ_CMD" /app/configs/Tdarr_Node_Config.json > /app/configs/Tdarr_Node_Config.json.tmp && \
                mv /app/configs/Tdarr_Node_Config.json.tmp /app/configs/Tdarr_Node_Config.json
            echo "$(date): ✅ Node config paths updated"
        else
            echo "$(date): ⚠️  jq not found - cannot update existing config, using as-is"
        fi
    else
        echo "$(date): Creating default Node config"
        cat > /app/configs/Tdarr_Node_Config.json << EOF
{
  "nodeID": "DeNiXeR",
  "nodeName": "DeNiXeR",
  "serverURL": "",
  "serverIP": "${NODE_SERVER_IP}",
  "serverPort": "8266",
  "handbrakePath": "HandBrakeCLI",
  "ffmpegPath": "ffmpeg",
  "ffprobePath": "ffprobe",
  "mediainfoPath": "mediainfo",
  "exiftoolPath": "exiftool",
  "mkvpropeditPath": "mkvpropedit",
  "pathTranslators": [
    {
      "server": "",
      "node": ""
    }
  ],
  "nodeType": "mapped",
  "unmappedNodeCache": "/app/unmappedNodeCache",
  "logLevel": "INFO",
  "priority": -1,
  "cronPluginUpdate": "",
  "apiKey": "",
  "maxLogSizeMB": 10,
  "pollInterval": 2000,
  "startPaused": false
}
EOF
        echo "$(date): ✅ Default Node config created"
    fi
    chmod 777 /app/configs/Tdarr_Node_Config.json
fi

# Start node if not disabled
if [ "$DISABLE_NODE" != "true" ]; then
    echo "$(date): Starting Tdarr Node..."
    cd Tdarr_Node
    ./Tdarr_Node &
    NODE_PID=$!
    echo "$(date): Node started with PID: $NODE_PID"
    cd ..
fi

echo "$(date): All services started."
echo "=== Enhanced Tdarr Ready ==="
echo "🚀 WebP support: ENABLED (MongoDB plugin compatible)"
echo "🎵 Professional audio: FDK-AAC, RubberBand"
echo "🎬 Advanced video: Placebo, Vulkan, OCR"
echo "📷 Next-gen formats: JPEG XL, AVIF"
echo "⚡ Hardware acceleration: Intel QSV, NVIDIA, AMD"
echo "🐍 Python scripting: Full environment available"
echo "📄 Subtitle extraction: CCExtractor support"
echo "🔄 File sync: rsync capabilities"
echo "📚 Documentation: AsciiDoc and Pandoc processing"
echo "👁️ OCR: Tesseract text recognition"
echo "🎤 AI Transcription: Whisper support (requires model)"
echo "🎮 Vulkan Video: AV1 encoding, VP9 decoding"
if [ "$ENABLE_TDARR_EXPORTER" = "true" ]; then
    echo "📊 Metrics: Tdarr Exporter running on port $TDARR_EXPORTER_PROMETHEUS_PORT"
fi

# Wait for processes to finish
wait