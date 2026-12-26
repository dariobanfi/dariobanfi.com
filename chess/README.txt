Woodpusher
==========

Play Lichess on a real chessboard. The phone's camera watches the pieces, sends your moves to Lichess and speaks your
opponent's moves, so you can make them on the board.

It is a static page: no server, no build step, no account of its own. The camera picture stays on the phone. The only
things it talks to are Lichess, and the two places it downloads the board recognition from (Hugging Face and jsDelivr,
about 33 MB the first time).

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
js/voice.js                       Speech and sounds
js/board.js, scene.js, pieces.js  Drawing the board and pieces
js/rules.js                       Moves in words, Lichess's notation, legal moves
lib/                              The recognition library, bundled; see lib/LICENSES.txt

Lichess allows this for rapid, classical and correspondence games, plus blitz against the computer or a friend.
Engine help is against its rules, and there is none here.
