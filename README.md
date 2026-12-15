# Gesture Meme

An interactive hamster sticker gallery with local webcam gesture tracking.

Pick a sticker or start the camera to switch between 17 expressions. Bring one fingertip near your lips to trigger Finger to lips. The page processes camera frames on your device and does not record or upload them.

The application is static and can be served over HTTPS or from localhost. MediaPipe model files load when the camera starts.

On phones, tracking samples a reduced-resolution camera frame and schedules face and hand detection separately. Choose Low power to reduce tracking load further. The preview stays active in manual mode, while tracking pauses.
