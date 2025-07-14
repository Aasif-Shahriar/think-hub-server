require("dotenv").config();
const express = require("express");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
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

const verifyAdmin = async (req, res, next) => {
  const email = req.user.email;
  const user = await usersCollection.findOne({ email });
  if (user?.role !== "admin")
    return res.status(403).send({ error: "Forbidden" });
  next();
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
    const commentsCollection = db.collection("comments");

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

    //get post details api.
    app.get("/posts/:id", async (req, res) => {
      try {
        const id = req.params.id;
        const post = await postsCollection.findOne({ _id: new ObjectId(id) });

        if (!post) return res.status(404).send({ message: "Post not found" });

        res.send(post);
      } catch (error) {
        res.status(500).send({ message: "Error fetching post" });
      }
    });

    //add post on db
    app.post("/posts", verifyJWT, async (req, res) => {
      const post = req.body;
      post.createdAt = new Date();
      post.upVote = 0;
      post.downVote = 0;
      try {
        const result = await postsCollection.insertOne(post);
        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Post creation failed" });
      }
    });

    //update after giving a vote on post
    app.patch("/posts/:id/vote", verifyJWT, async (req, res) => {
      const { voteType } = req.body;
      const { id } = req.params;

      const update =
        voteType === "up" ? { $inc: { upVote: 1 } } : { $inc: { downVote: 1 } };

      try {
        const result = await postsCollection.updateOne(
          { _id: new ObjectId(id) },
          update
        );
        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Vote failed" });
      }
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

    //get logged in user.
    app.get("/users/:email", async (req, res) => {
      try {
        const user = await usersCollection.findOne({ email: req.params.email });
        res.send(user);
      } catch (err) {
        res.status(500).send({ error: "User not found" });
      }
    });

    //add user on db
    app.post("/users", async (req, res) => {
      const user = req.body;
      try {
        const existingUser = await usersCollection.findOne({
          email: user.email,
        });
        if (!existingUser) {
          const result = await usersCollection.insertOne(user);
          res.send(result);
        } else {
          res.send({ message: "User already exists" });
        }
      } catch (err) {
        res.status(500).send({ error: "User creation failed" });
      }
    });

    //get comments
    app.get("/posts/:id/comments", async (req, res) => {
      const postId = req.params.id;

      try {
        const comments = await commentsCollection
          .find({ postId }) 
          .sort({ createdAt: -1 })
          .toArray();

        res.send(comments);
      } catch (err) {
        console.error("Error fetching comments:", err);
        res.status(500).send({ error: "Failed to fetch comments" });
      }
    });

    //add comments on db
    app.post("/posts/:id/comments", verifyJWT, async (req, res) => {
      const { text, userName, userImage } = req.body;
      const postId = req.params.id;

      if (!text || !userName || !userImage) {
        return res.status(400).send({ error: "Missing comment data" });
      }

      const comment = {
        postId,
        text,
        createdAt: new Date(),
        userEmail: req.user.email,
        userName,
        userImage,
      };

      try {
        const result = await commentsCollection.insertOne(comment);
        res.send(result);
      } catch (err) {
        console.error("Error inserting comment:", err);
        res.status(500).send({ error: "Failed to add comment" });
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
