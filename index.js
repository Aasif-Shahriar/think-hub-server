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

app.post("/logout", (req, res) => {
  res
    .clearCookie("token", {
      httpOnly: true,
      secure: true, // make sure same as when you set it
      sameSite: "None", // same config
    })
    .send({ success: true, message: "Logged out" });
});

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
    const announcementsCollection = db.collection("announcements");

    // get /posts?page=1&limit=5&sort=popular [public and private]
    app.get("/posts", async (req, res) => {
      try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 5;
        const sortType = req.query.sort || "recent";

        const skip = (page - 1) * limit;

        let sortOption = {};

        if (sortType === "popular") {
          // Sort by upVote - downVote
          sortOption = { score: -1 };
        } else {
          // Default: recent posts
          sortOption = { createdAt: -1 };
        }

        // Compute score dynamically during query using aggregation
        const pipeline = [
          {
            $addFields: {
              score: { $subtract: ["$upVote", "$downVote"] },
            },
          },
          {
            $sort: sortOption,
          },
          {
            $skip: skip,
          },
          {
            $limit: limit,
          },
        ];

        const postsCursor = postsCollection.aggregate(pipeline);
        const posts = await postsCursor.toArray();

        const total = await postsCollection.countDocuments();

        res.send({ posts, total });
      } catch (err) {
        console.error(err);
        res.status(500).send({ error: "Failed to fetch posts" });
      }
    });

    // GET tags - Return top tags [Public api]
    app.get("/tags", async (req, res) => {
      try {
        const pipeline = [
          { $unwind: "$tags" },
          { $group: { _id: "$tags", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 10 },
        ];

        const tags = await postsCollection.aggregate(pipeline).toArray();
        res.send(tags);
      } catch (error) {
        res.status(500).send({ error: "Failed to fetch tags" });
      }
    });

    //get tags on search [public api]
    app.get("/posts/search", async (req, res) => {
      const { tag } = req.query;
      if (!tag) {
        return res.send({ posts: [], total: 0 });
      }

      const posts = await postsCollection
        .find({ tags: { $in: [tag] } })
        .sort({ createdAt: -1 })
        .toArray();

      const total = posts.length; // <-- important

      res.send({ posts, total });
    });

    app.get("/announcements", async (req, res) => {
      try {
        const announcements = await db
          .collection("announcements")
          .find({})
          .sort({ createdAt: -1 })
          .toArray();

        res.send({ announcements });
      } catch (error) {
        res.status(500).send({ error: "Failed to fetch announcements" });
      }
    });

    //server starter api
    app.get("/", (req, res) => {
      res.send("ThinkHub server is thinking");
    });

    app.listen(port, () => console.log(`Server running on port ${port}`));
  } catch (err) {
    console.error(err);
  }
}

run();
