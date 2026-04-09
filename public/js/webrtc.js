const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

export class WebRTCManager {
  constructor(wsClient) {
    this.ws = wsClient;
    this.localStream = null;
    this.screenStream = null;
    this.peers = new Map(); // userId -> RTCPeerConnection
    this.onRemoteStream = null; // callback(userId, stream)

    // Handle signaling messages from WebSocket
    this.ws.onSignaling = (message) => this.handleSignaling(message);
  }

  async startLocalMedia() {
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: true
      });

      // Show local video
      const localVideo = document.getElementById('local-video');
      if (localVideo) {
        localVideo.srcObject = this.localStream;
      }

      return this.localStream;
    } catch (err) {
      console.error('Failed to access media devices:', err);
      // Try audio only
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        return this.localStream;
      } catch (audioErr) {
        console.error('Failed to access audio:', audioErr);
        return null;
      }
    }
  }

  createPeerConnection(userId) {
    if (this.peers.has(userId)) {
      return this.peers.get(userId);
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    // Add local tracks
    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        pc.addTrack(track, this.localStream);
      });
    }

    // ICE candidates
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.ws.send({
          type: 'ice-candidate',
          targetUserId: userId,
          candidate: event.candidate
        });
      }
    };

    // Remote stream
    pc.ontrack = (event) => {
      if (this.onRemoteStream && event.streams[0]) {
        this.onRemoteStream(userId, event.streams[0]);
      }
    };

    pc.oniceconnectionstatechange = () => {
      console.log(`ICE state with ${userId}: ${pc.iceConnectionState}`);
      if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
        this.closePeer(userId);
      }
    };

    this.peers.set(userId, pc);
    return pc;
  }

  async createOffer(userId) {
    const pc = this.createPeerConnection(userId);

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      this.ws.send({
        type: 'offer',
        targetUserId: userId,
        sdp: offer
      });
    } catch (err) {
      console.error('Failed to create offer:', err);
    }
  }

  async handleSignaling(message) {
    const { type, fromUserId, sdp, candidate } = message;

    switch (type) {
      case 'offer': {
        const pc = this.createPeerConnection(fromUserId);
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        this.ws.send({
          type: 'answer',
          targetUserId: fromUserId,
          sdp: answer
        });
        break;
      }

      case 'answer': {
        const pc = this.peers.get(fromUserId);
        if (pc) {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        }
        break;
      }

      case 'ice-candidate': {
        const pc = this.peers.get(fromUserId);
        if (pc && candidate) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (err) {
            console.error('Failed to add ICE candidate:', err);
          }
        }
        break;
      }
    }
  }

  toggleAudio(enabled) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach(t => { t.enabled = enabled; });
    }
  }

  toggleVideo(enabled) {
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach(t => { t.enabled = enabled; });
    }
  }

  async shareScreen() {
    try {
      this.screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false
      });

      const screenTrack = this.screenStream.getVideoTracks()[0];

      // Replace video track in all peer connections
      this.peers.forEach((pc) => {
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if (sender) {
          sender.replaceTrack(screenTrack);
        }
      });

      // When user stops screen sharing
      screenTrack.onended = () => {
        this.stopScreenShare();
      };
    } catch (err) {
      console.error('Screen share failed:', err);
    }
  }

  stopScreenShare() {
    if (!this.localStream) return;

    const videoTrack = this.localStream.getVideoTracks()[0];
    if (videoTrack) {
      this.peers.forEach((pc) => {
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if (sender) {
          sender.replaceTrack(videoTrack);
        }
      });
    }

    if (this.screenStream) {
      this.screenStream.getTracks().forEach(t => t.stop());
      this.screenStream = null;
    }
  }

  closePeer(userId) {
    const pc = this.peers.get(userId);
    if (pc) {
      pc.close();
      this.peers.delete(userId);
    }
  }

  closeAll() {
    this.peers.forEach((pc) => pc.close());
    this.peers.clear();

    if (this.localStream) {
      this.localStream.getTracks().forEach(t => t.stop());
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach(t => t.stop());
    }
  }
}
