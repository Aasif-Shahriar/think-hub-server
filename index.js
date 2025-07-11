require("dotenv").config();
const express = require("express");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const { MongoClient, ServerApiVersion } = require("mongodb");
const admin = require("firebase-admin");
const jwt = require("jsonwebtoken");
const app = express();
const port = process.env.PORT || 5000;

//middleware
app.use(
  cors({
    origin: ["http://localhost:5173"],
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json());

const serviceAccount = require("./firebase-adminsdk.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

app.post("/jwt", async (req, res) => {
  const { firebaseToken } = req.body;

  try {
    const decodedUser = await admin.auth().verifyIdToken(firebaseToken);
    const email = decodedUser.email;

    const token = jwt.sign({ email }, process.env.JWT_SECRET, {
      expiresIn: "365d",
    });

    res
      .cookie("token", token, {
        httpOnly: true,
        secure: false, // set to true in production
        sameSite: "Lax", // set to Lax or None depending on frontend hosting
      })
      .send({ success: true });
  } catch (error) {
    res.status(401).send({ error: "Invalid Firebase token" });
  }
});

const verifyJWT = (req, res, next) => {
  const token = req.cookies?.token;
  if (!token) return res.status(401).send({ error: "Unauthorized" });

  jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
    if (err) return res.status(403).send({ error: "Forbidden" });
    req.user = decoded;
    next();
  });
};

//API start
const uri = process.env.MONGO_URL;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    const db = client.db("thinkHubDB");
    const postsCollection = db.collection("posts");
    const usersCollection = db.collection("users");
    // now you can use these in your routes above
    app.get('/',(req,res)=>{
        res.send('ThinkHub server is thinking')
    })

    app.listen(port, () => console.log(`Server running on port ${port}`));
  } catch (err) {
    console.error(err);
  }
}

run();
