Woodpusher
==========

Play Lichess on a real chessboard. The phone's camera watches the pieces, sends your moves to Lichess and speaks your
opponent's moves, so you can make them on the board.

It is a static page: no server, no build step, no account of its own. The camera picture and the sound from the microphone
stay on the phone. The only things it talks to are Lichess, and the two places it downloads the board recognition from
(Hugging Face and jsDelivr, about 33 MB the first time). The voice is 11 MB, and the speech recognition 32 MB if used.

Talking to it
-------------

Tap Talk, then say one word: play, repeat, time, status, draw, undo, resign, quiet or help, and yes or no when it asks. Only a
word on its own counts. It asks before a draw offer, a takeback or a resignation. Moves come from the camera, not the voice:
"e" and "a" are too easily mixed up. js/talk.js has the list.

The voice
---------

Every sentence is a few recordings played one after another. js/lines.js lists them all, and voice/NAME-3.bin and .json hold
them for one voice: the .json gives where each piece starts in the .bin and how long it is, as MP3. To add a voice, record
everyLine() and add its name to SPEAKERS in js/voice.js. Names and free text in the chat are read by the phone's own voice.

Setting up the phone
--------------------

- Stand it so all 64 squares are in the picture, with the tall pieces in view too.
- It doesn't have to look straight down. On 432 photos of real boards the recognition was best from 35 to 50 degrees, and
  clearly worse under 30, where pieces hide each other. The app shows the angle while you set up.
- Back camera: put the phone beside the board, and listen for the moves.
- Front camera: put the phone across from you, facing you, and you can see the screen as well.
- Keep it plugged in for long games.

How a move is read
------------------

1. lib/recorder.js finds the board in the picture and says, for each square, how likely each piece is, about five
   times a second.
2. js/watcher.js averages those readings and finds the legal move that best explains which squares are now white,
   black or empty. It doesn't rely on telling a bishop from a pawn.
3. js/hand.js compares the picture with one taken when the board last matched the game. While a hand is still over the
   board, nothing counts.
4. js/referee.js puts that together. A move goes out by itself when the readings and the picture agree on it. When they
   leave a doubt, the app asks "Was this your move?" or "Where is it now?" instead of guessing.

Files
-----

js/app.js                         The screens, and what is said when
js/game.js                        One live game: its stream, clocks and sending moves
js/lichess.js                     Signing in and the Lichess Board API
js/eyes.js                        The camera and the recognition model
js/start.js                       Starts the app, or says what the browser is missing
js/voice.js, lines.js             Speech and sounds, and everything it can say
js/ears.js, mic.js, talk.js       The microphone, the speech recognition, and what the words mean
js/board.js, scene.js, pieces.js  Drawing the board and pieces
js/rules.js                       Moves in words, Lichess's notation, legal moves
lib/                              The recognition library, bundled; see lib/LICENSES.txt

Lichess allows this for rapid, classical and correspondence games, plus blitz against the computer or a friend.
Engine help is against its rules, and there is none here.
