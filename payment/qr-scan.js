// neoviet360/payment/qr-scan.js
// Reads a QR code with the camera or from a picture, on the device: no image leaves it. What the text means is up to the caller.
const QRScan = {
  READER: './public/vendor/jsqr-1.4.0.js',
  EVERY: 150, // ms between two looks at the camera
  VIDEO_SIDE: 800,
  PICTURE_SIDES: [1000, 2000, 500], // a code can be missed at one size and found at another

  _reader: null,

  /** The decoder is 250 KB, so it comes only when somebody scans. */
  _loadReader: () => {
    QRScan._reader ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = QRScan.READER;
      script.onload = () => resolve(window.jsQR);
      script.onerror = () => {
        script.remove();
        QRScan._reader = null;
        reject(new Error('Chưa tải được phần đọc mã. Bạn kiểm tra mạng rồi thử lại.'));
      };
      document.head.appendChild(script);
    });
    return QRScan._reader;
  },

  /** The text of the code in a picture or video frame, null when there is none. A white edge helps with pictures cut close to the code. */
  _read: (jsQR, source, width, height, side, options) => {
    const scale = Math.min(1, side / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const edge = 16;
    const canvas = document.createElement('canvas');
    canvas.width = w + edge * 2;
    canvas.height = h + edge * 2;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, edge, edge, w, h);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(data, canvas.width, canvas.height, options)?.data ?? null;
  },

  /** The text in a picture file. Throws an Error with words for the customer. */
  picture: async (file) => {
    const jsQR = await QRScan._loadReader();
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode().catch(() => { throw new Error('Không mở được ảnh này. Bạn chọn ảnh PNG hoặc JPG.'); });
      for (const side of QRScan.PICTURE_SIDES) {
        const text = QRScan._read(jsQR, image, image.naturalWidth, image.naturalHeight, side);
        if (text !== null) return text;
      }
      throw new Error('Không tìm thấy mã QR trong ảnh. Bạn chọn ảnh rõ hơn, thấy đủ bốn góc của mã.');
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  _openCamera: () => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Trình duyệt này không mở được camera.');
    return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } });
  },

  _cameraProblem: (error) => ({
    NotAllowedError: 'Bạn chưa cho phép dùng camera. Cho phép Camera cho trang này trong cài đặt của trình duyệt rồi thử lại.',
    SecurityError: 'Bạn chưa cho phép dùng camera. Cho phép Camera cho trang này trong cài đặt của trình duyệt rồi thử lại.',
    NotFoundError: 'Không tìm thấy camera trên thiết bị này.',
    OverconstrainedError: 'Không tìm thấy camera trên thiết bị này.',
    NotReadableError: 'Camera đang được ứng dụng khác dùng. Bạn đóng ứng dụng đó rồi thử lại.'
  })[error?.name] || (error?.name === 'Error' ? error.message : 'Chưa mở được camera. Bạn thử lại nhé.'),

  /**
   * The camera in a dialog. onText(text) gets the first code found and returns '' when it can be used, or words saying why not.
   * onPicture runs when the customer prefers a picture. The camera is off as soon as a code is found or the dialog or the page is gone.
   */
  camera: ({ onText, onPicture }) => {
    const box = UI.dialog({
      title: 'Quét mã QR',
      body: `<div class="pay-scan" id="qr-scan-view"><video id="qr-scan-video" autoplay playsinline muted aria-label="Hình từ camera"></video></div>
        <div id="qr-scan-status" role="status"></div>`,
      actions: `${UI.button('Đóng', { attrs: 'data-do="close"' })}${UI.button('Chọn ảnh có mã QR', { icon: 'image', id: 'btn-scan-picture' })}`
    });
    const view = box.querySelector('#qr-scan-view');
    const video = box.querySelector('#qr-scan-video');
    const status = box.querySelector('#qr-scan-status');
    const main = document.getElementById('main-content');
    const page = main.firstElementChild;
    let stream = null;
    let timer = 0;

    const off = () => {
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      video.srcObject = null;
    };
    const here = () => video.isConnected && page.isConnected && auth.isLoggedIn();
    const watch = new MutationObserver(() => {
      if (here()) return;
      off();
      watch.disconnect();
      if (video.isConnected) Modal.close();
    });
    watch.observe(box, { childList: true });
    watch.observe(main, { childList: true });

    const say = (text) => { status.innerHTML = `<p class="nv-muted">${UI.esc(text)}</p>`; };
    const stopWith = (problem, retry) => {
      off();
      view.hidden = true;
      status.innerHTML = `${UI.notice(problem, { tone: 'warn' })}<div class="pay-scan-again">${UI.button(retry, { kind: 'main', icon: 'camera', id: 'btn-scan-again', block: true })}</div>`;
      status.querySelector('#btn-scan-again').addEventListener('click', () => {
        box.focus({ preventScroll: true });
        start();
      });
    };

    const look = (jsQR) => {
      if (!stream) return;
      if (!here()) {
        off();
        return;
      }
      const text = video.readyState >= 2 && video.videoWidth
        ? QRScan._read(jsQR, video, video.videoWidth, video.videoHeight, QRScan.VIDEO_SIDE, { inversionAttempts: 'dontInvert' }) : null;
      if (text === null) {
        timer = setTimeout(look, QRScan.EVERY, jsQR);
        return;
      }
      off();
      const problem = onText(text);
      if (problem) stopWith(problem, 'Quét mã khác');
    };

    const start = async () => {
      view.hidden = false;
      say('Đang mở camera…');
      try {
        const opened = await QRScan._openCamera();
        if (!here()) {
          opened.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = opened;
        stream.getTracks().forEach((track) => track.addEventListener('ended', () => {
          if (stream === opened) stopWith('Camera vừa bị tắt.', 'Thử lại');
        }));
        video.srcObject = stream;
        video.play()?.catch(() => {}); // autoplay may have started it already
        const jsQR = await QRScan._loadReader();
        if (!stream) return;
        say('Đưa mã QR vào giữa khung hình.');
        look(jsQR);
      } catch (error) {
        if (here()) stopWith(QRScan._cameraProblem(error), 'Thử lại');
        else off();
      }
    };

    box.querySelector('#btn-scan-picture').addEventListener('click', () => {
      Modal.close();
      onPicture();
    });
    start();
  }
};
