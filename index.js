require("dotenv").config();
const express = require("express");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const admin = require("firebase-admin");
const jwt = require("jsonwebtoken");
const app = express();
const port = process.env.PORT || 5000;

// middleware
app.use(
  cors({
    origin: ["http://localhost:5173", "https://think-hub.netlify.app"],
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json());

// Firebase Admin setup
// const serviceAccount = require("./thinkhub_firebase_admin_sdk.json");
const decoded = Buffer.from(
  process.env.FIREBASE_PRIVATE_KEY,
  "base64"
).toString("utf8");
const serviceAccount = JSON.parse(decoded);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

let usersCollection;
let postsCollection;
let announcementsCollection;
let commentsCollection;
let reportsCollection;
let tagsCollection;
let challengeCollections;
let challengeParticipantsCollection;

// JWT verification middleware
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
  try {
    const user = await usersCollection.findOne({ email });
    if (user?.role !== "admin")
      return res.status(403).send({ error: "Forbidden" });
    // console.log("User email in verifyAdmin:", email);
    // console.log("User role in verifyAdmin:", user?.role);
    next();
  } catch (err) {
    console.error("verifyAdmin error:", err);
    res.status(500).send({ error: "Server error in admin verification" });
  }
};

// POST /jwt route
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
        secure: true,
        sameSite: "None",
      })
      .send({ success: true });
  } catch (error) {
    res.status(401).send({ error: "Invalid Firebase token" });
  }
});

// POST /logout
app.post("/logout", (req, res) => {
  res
    .clearCookie("token", {
      httpOnly: true,
      secure: false,
      sameSite: "None",
    })
    .send({ success: true, message: "Logged out" });
});

// MongoDB connection
const uri = process.env.MONGO_URL;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// Connect DB and start server
async function run() {
  try {
    const db = client.db("thinkHubDB");

    postsCollection = db.collection("posts");
    usersCollection = db.collection("users");
    announcementsCollection = db.collection("announcements");
    commentsCollection = db.collection("comments");
    reportsCollection = db.collection("reports");
    tagsCollection = db.collection("tags");
    challengeCollections = db.collection("challenges");
    challengeParticipantsCollection = db.collection("challenge_participants");

    // get /posts [page,limit,sort]
    app.get("/posts", async (req, res) => {
      try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 5;
        const sortType = req.query.sort || "recent";

        const skip = (page - 1) * limit;

        let sortOption = {};

        if (sortType === "popular") {
          sortOption = { score: -1 };
        } else {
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
    app.get("/tags/popular", async (req, res) => {
      try {
        const pipeline = [
          { $unwind: "$tags" },
          { $group: { _id: "$tags", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 20 },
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

      const total = posts.length;

      res.send({ posts, total });
    });

    // Get top voted posts (for featured section)
    app.get("/posts/top-voted", async (req, res) => {
      try {
        const pipeline = [
          {
            $addFields: {
              // Calculate score and engagement
              score: { $subtract: ["$upVote", "$downVote"] },
              engagement: {
                $add: [
                  { $subtract: ["$upVote", "$downVote"] }, // net votes
                  { $size: "$commentsList" }, // comment count
                ],
              },
            },
          },
          {
            $sort: {
              score: -1, // Primary sort by votes
              engagement: -1, // Secondary by engagement
              createdAt: -1, // Tertiary by recency
            },
          },
          { $limit: 5 }, // Only get top 5
          {
            $project: {
              // Only include needed fields
              title: 1,
              authorName: 1,
              authorImage: 1,
              upVote: 1,
              downVote: 1,
              score: 1,
              tags: 1,
              createdAt: 1,
              commentCount: { $size: "$commentsList" },
            },
          },
        ];

        const topPosts = await postsCollection.aggregate(pipeline).toArray();
        res.send(topPosts);
      } catch (err) {
        console.error("Failed to fetch top voted posts:", err);
        res.status(500).send({ error: "Failed to fetch top posts" });
      }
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

    app.get("/posts/user/:email", verifyJWT, async (req, res) => {
      try {
        const email = req.params.email;
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 5;
        const sortType = req.query.sort || "recent";

        const skip = (page - 1) * limit;

        let sortOption = {};
        if (sortType === "popular") {
          sortOption = { score: -1 };
        } else {
          sortOption = { createdAt: -1 };
        }

        const pipeline = [
          { $match: { authorEmail: email } },
          {
            $addFields: {
              score: { $subtract: ["$upVote", "$downVote"] },
            },
          },
          {
            $lookup: {
              from: "comments",
              let: { postId: { $toString: "$_id" } },
              pipeline: [
                { $match: { $expr: { $eq: ["$postId", "$$postId"] } } },
              ],
              as: "commentsList",
            },
          },
          {
            $addFields: {
              commentsCount: { $size: "$commentsList" },
            },
          },
          {
            $project: {
              commentsList: 0,
            },
          },
          { $sort: sortOption },
          { $skip: skip },
          { $limit: limit },
        ];

        const posts = await postsCollection.aggregate(pipeline).toArray();
        const total = await postsCollection.countDocuments({
          authorEmail: email,
        });

        res.send({ posts, total });
      } catch (err) {
        console.error(err);
        res.status(500).send({ error: "Failed to fetch user posts" });
      }
    });

    //add post on db
    app.post("/posts", verifyJWT, async (req, res) => {
      const post = req.body;
      const userEmail = req.user?.email;

      try {
        // 1. Find the user by email
        const user = await usersCollection.findOne({ email: userEmail });

        if (!user) {
          return res.status(404).send({ error: "User not found" });
        }

        // 2. Count how many posts the user already created
        const userPostCount = await postsCollection.countDocuments({
          authorEmail: userEmail,
        });

        // 3. Enforce membership post limit
        if (
          user.membership === "bronze" &&
          !user.isMember &&
          userPostCount >= 5
        ) {
          return res
            .status(403)
            .send({ error: "Bronze members can only create up to 5 posts" });
        }

        // 4. Add post fields
        post.createdAt = new Date();
        post.upVote = 0;
        post.downVote = 0;
        post.authorEmail = userEmail;

        // 5. Save the post
        const result = await postsCollection.insertOne(post);
        res.send(result);
      } catch (err) {
        console.error("Post creation error:", err);
        res.status(500).send({ error: "Post creation failed" });
      }
    });

    //update after giving a vote on post
    app.patch("/posts/:id/vote", verifyJWT, async (req, res) => {
      const postId = req.params.id;
      const { voteType } = req.body;
      const userEmail = req.user.email;

      try {
        const post = await postsCollection.findOne({
          _id: new ObjectId(postId),
        });

        if (!post) return res.status(404).send({ error: "Post not found" });

        const alreadyUpvoted = post.upVoters?.includes(userEmail);
        const alreadyDownvoted = post.downVoters?.includes(userEmail);

        let update = {};

        if (voteType === "up") {
          if (alreadyUpvoted) {
            return res.status(403).send({ error: "Already upvoted" });
          } else if (alreadyDownvoted) {
            // Switch from downvote to upvote
            update = {
              $inc: { upVote: 1, downVote: -1 },
              $push: { upVoters: userEmail },
              $pull: { downVoters: userEmail },
            };
          } else {
            // First time upvoting
            update = {
              $inc: { upVote: 1 },
              $push: { upVoters: userEmail },
            };
          }
        } else if (voteType === "down") {
          if (alreadyDownvoted) {
            return res.status(403).send({ error: "Already downvoted" });
          } else if (alreadyUpvoted) {
            // Switch from upvote to downvote
            update = {
              $inc: { downVote: 1, upVote: -1 },
              $push: { downVoters: userEmail },
              $pull: { upVoters: userEmail },
            };
          } else {
            // First time downvoting
            update = {
              $inc: { downVote: 1 },
              $push: { downVoters: userEmail },
            };
          }
        } else {
          return res.status(400).send({ error: "Invalid vote type" });
        }

        const result = await postsCollection.updateOne(
          { _id: new ObjectId(postId) },
          update
        );

        res.send(result);
      } catch (err) {
        console.error(err);
        res.status(500).send({ error: "Vote failed" });
      }
    });

    //[need to update this system(later || after a-12)]
    // app.patch("/posts/:id/vote", verifyJWT, async (req, res) => {
    //   const postId = req.params.id;
    //   const { voteType } = req.body;
    //   const userEmail = req.user.email;

    //   try {
    //     const post = await postsCollection.findOne({
    //       _id: new ObjectId(postId),
    //     });
    //     if (!post) return res.status(404).send({ error: "Post not found" });

    //     const isUpVoter = post.upVoters?.includes(userEmail);
    //     const isDownVoter = post.downVoters?.includes(userEmail);

    //     // Undo upvote
    //     if (voteType === "up" && isUpVoter) {
    //       await postsCollection.updateOne(
    //         { _id: new ObjectId(postId) },
    //         {
    //           $inc: { upVote: -1 },
    //           $pull: { upVoters: userEmail },
    //         }
    //       );
    //       return res.send({ message: "Upvote removed" });
    //     }

    //     // Undo downvote
    //     if (voteType === "down" && isDownVoter) {
    //       await postsCollection.updateOne(
    //         { _id: new ObjectId(postId) },
    //         {
    //           $inc: { downVote: -1 },
    //           $pull: { downVoters: userEmail },
    //         }
    //       );
    //       return res.send({ message: "Downvote removed" });
    //     }

    //     // Switch from down to up
    //     if (voteType === "up" && isDownVoter) {
    //       await postsCollection.updateOne(
    //         { _id: new ObjectId(postId) },
    //         {
    //           $inc: { upVote: 1, downVote: -1 },
    //           $push: { upVoters: userEmail },
    //           $pull: { downVoters: userEmail },
    //         }
    //       );
    //       return res.send({ message: "Switched to upvote" });
    //     }

    //     // Switch from up to down
    //     if (voteType === "down" && isUpVoter) {
    //       await postsCollection.updateOne(
    //         { _id: new ObjectId(postId) },
    //         {
    //           $inc: { downVote: 1, upVote: -1 },
    //           $push: { downVoters: userEmail },
    //           $pull: { upVoters: userEmail },
    //         }
    //       );
    //       return res.send({ message: "Switched to downvote" });
    //     }

    //     // First time vote
    //     const update =
    //       voteType === "up"
    //         ? { $inc: { upVote: 1 }, $push: { upVoters: userEmail } }
    //         : { $inc: { downVote: 1 }, $push: { downVoters: userEmail } };

    //     await postsCollection.updateOne({ _id: new ObjectId(postId) }, update);

    //     res.send({ message: "Vote added" });
    //   } catch (err) {
    //     console.error(err);
    //     res.status(500).send({ error: "Vote failed" });
    //   }
    // });

    //delete a post
    app.delete("/posts/:id", verifyJWT, async (req, res) => {
      const postId = req.params.id;

      try {
        const result = await postsCollection.deleteOne({
          _id: new ObjectId(postId),
        });

        if (result.deletedCount === 0) {
          return res.status(404).send({ error: "Post not found" });
        }

        res.send({
          message: "Post deleted successfully",
          deletedCount: result.deletedCount,
        });
      } catch (err) {
        console.error("Delete error:", err);
        res.status(500).send({ error: "Failed to delete post" });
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

    app.delete("/comments/:id", verifyJWT, verifyAdmin, async (req, res) => {
      const commentId = req.params.id;
      try {
        const result = await commentsCollection.deleteOne({
          _id: new ObjectId(commentId),
        });
        if (result.deletedCount === 0) {
          return res.status(404).send({ error: "Comment not found" });
        }
        res.send({ message: "Comment deleted successfully" });
      } catch (err) {
        console.error("Error deleting comment:", err);
        res.status(500).send({ error: "Failed to delete comment" });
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

    // Add to your Express server
    app.post("/announcements", verifyJWT, verifyAdmin, async (req, res) => {
      try {
        const announcement = req.body;
        const result = await announcementsCollection.insertOne(announcement);
        res.send(result);
      } catch (error) {
        console.error("Failed to post announcement", error);
        res.status(500).send({ message: "Error posting announcement" });
      }
    });

    // GET /users?search=asif
    app.get("/users", verifyJWT, verifyAdmin, async (req, res) => {
      const search = req.query.search || "";
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 10;

      const query = search ? { name: { $regex: search, $options: "i" } } : {};

      try {
        const total = await usersCollection.countDocuments(query);
        const users = await usersCollection
          .find(query)
          .skip((page - 1) * limit)
          .limit(limit)
          .toArray();

        res.send({ users, total });
      } catch (err) {
        res.status(500).send({ error: "Failed to fetch users" });
      }
    });

    //get logged in user.
    app.get("/users/:email", verifyJWT, async (req, res) => {
      const requestedEmail = req.params.email;
      const loggedInEmail = req.user.email;

      if (requestedEmail !== loggedInEmail) {
        return res.status(403).send({ error: "Forbidden: Access denied" });
      }

      try {
        const user = await usersCollection.findOne({ email: requestedEmail });
        if (!user) {
          return res.status(404).send({ error: "User not found" });
        }
        res.send(user);
      } catch (err) {
        res.status(500).send({ error: "Failed to fetch user" });
      }
    });

    app.get("/users/leaders", async (req, res) => {
      try {
        const pipeline = [
          {
            $group: {
              _id: "$authorEmail",
              name: { $first: "$authorName" },
              avatar: { $first: "$authorImage" },
              postCount: { $sum: 1 },
              score: {
                $sum: {
                  $subtract: [
                    { $ifNull: ["$upVote", 0] },
                    { $ifNull: ["$downVote", 0] },
                  ],
                },
              },
              topTitle: { $first: "$title" }, // optional: for tooltip
            },
          },
          { $sort: { score: -1, postCount: -1 } },
          { $limit: 10 },
          {
            $project: {
              _id: 0,
              email: "$_id",
              name: 1,
              avatar: 1,
              postCount: 1,
              score: 1,
              topTitle: 1,
            },
          },
        ];

        const leaders = await postsCollection.aggregate(pipeline).toArray();
        res.json(leaders);
      } catch (error) {
        console.error("Failed to fetch leaders:", error);
        res.status(500).json({ error: "Failed to fetch leaderboard" });
      }
    });

    //  GET role by email
    app.get("/users/:email/role", verifyJWT, async (req, res) => {
      const email = req.params.email;

      //verify the requesting user is the same
      if (email !== req.user.email) {
        return res.status(403).send({ error: "Forbidden" });
      }

      try {
        const user = await usersCollection.findOne({ email });
        if (!user) {
          return res.status(404).send({ error: "User not found" });
        }

        res.send({ role: user.role });
      } catch (error) {
        console.error("Failed to fetch user role:", error);
        res.status(500).send({ error: "Failed to fetch user role" });
      }
    });

    //add user on db
    app.post("/users", async (req, res) => {
      const { name, email, photoURL } = req.body;

      if (!email) {
        return res.status(400).send({ error: "Email is required" });
      }

      try {
        const existingUser = await usersCollection.findOne({ email });

        if (existingUser) {
          return res.send({ message: "User already exists" });
        }

        const newUser = {
          name,
          email,
          photoURL,
          role: "user",
          membership: "bronze",
          isMember: true,
          createdAt: new Date(),
        };

        const result = await usersCollection.insertOne(newUser);
        res.send(result);
      } catch (err) {
        if (err.code === 11000) {
          return res.send({ message: "User already exists" });
        }
        console.error("User save failed:", err);
        res.status(500).send({ error: "Failed to save user" });
      }
    });

    //add about data in the users collection
    app.patch("/users/:email", verifyJWT, async (req, res) => {
      const { aboutMe } = req.body;
      const email = req.params.email;

      try {
        const result = await usersCollection.updateOne(
          { email },
          { $set: { aboutMe } }
        );
        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Failed to update About Me" });
      }
    });

    // PATCH /users/:email/role
    app.patch(
      "/users/:email/role",
      verifyJWT,
      verifyAdmin,
      async (req, res) => {
        const email = req.params.email;
        const { role } = req.body;

        try {
          const result = await usersCollection.updateOne(
            { email },
            { $set: { role } }
          );
          res.send({ message: "Role updated", result });
        } catch (err) {
          res.status(500).send({ error: "Failed to update role" });
        }
      }
    );

    app.patch("/users/member/:email", verifyJWT, async (req, res) => {
      const email = req.params.email;
      const updateDoc = {
        $set: {
          isMember: true,
          membership: "gold",
        },
      };
      const result = await usersCollection.updateOne({ email }, updateDoc);
      res.send(result);
    });

    // Get all reports with comment & post info
    app.get("/reports", verifyJWT, verifyAdmin, async (req, res) => {
      try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 5;
        const skip = (page - 1) * limit;

        const total = await reportsCollection.countDocuments();

        const reports = await reportsCollection
          .aggregate([
            { $sort: { reportedAt: -1 } },
            { $skip: skip },
            { $limit: limit },
            {
              $addFields: {
                commentObjectId: { $toObjectId: "$commentId" },
              },
            },
            {
              $lookup: {
                from: "comments",
                localField: "commentObjectId",
                foreignField: "_id",
                as: "commentDetails",
              },
            },
            { $unwind: "$commentDetails" },
            {
              $project: {
                _id: 1,
                feedback: 1,
                reportedBy: 1,
                reportedAt: 1,
                commentId: "$commentDetails._id",
                commentText: "$commentDetails.text",
                postId: "$commentDetails.postId",
                commentAuthorName: "$commentDetails.userName",
                commentAuthorEmail: "$commentDetails.userEmail",
                commentAuthorImage: "$commentDetails.userImage",
              },
            },
          ])
          .toArray();

        res.send({ reports, total });
      } catch (err) {
        console.error("Error fetching reports:", err);
        res.status(500).send({ error: "Failed to load reports" });
      }
    });

    app.post("/reports", verifyJWT, async (req, res) => {
      const { commentId, feedback } = req.body;
      const userEmail = req.user.email;

      if (!commentId || !feedback) {
        return res.status(400).send({ error: "Missing commentId or feedback" });
      }

      try {
        const existingReport = await reportsCollection.findOne({
          commentId,
          reportedBy: userEmail,
        });

        if (existingReport) {
          return res
            .status(409)
            .send({ message: "You have already reported this comment." });
        }

        const report = {
          commentId,
          feedback,
          reportedBy: userEmail,
          reportedAt: new Date(),
        };

        const result = await reportsCollection.insertOne(report);
        res.send(result);
      } catch (err) {
        console.error("Error saving report:", err);
        res.status(500).send({ error: "Failed to report comment" });
      }
    });

    app.delete("/reports/:id", verifyJWT, verifyAdmin, async (req, res) => {
      const reportId = req.params.id;

      try {
        const result = await reportsCollection.deleteOne({
          _id: new ObjectId(reportId),
        });
        if (result.deletedCount === 0) {
          return res.status(404).send({ message: "Report not found" });
        }
        res.send({ success: true, message: "Report dismissed successfully" });
      } catch (err) {
        console.error("Error dismissing report:", err);
        res.status(500).send({ error: "Failed to dismiss report" });
      }
    });

    app.get("/tags", verifyJWT, async (req, res) => {
      try {
        const tags = await db.collection("tags").find({}).toArray();
        res.send(tags);
      } catch (error) {
        res.status(500).send({ error: "Failed to fetch tags" });
      }
    });

    app.post("/tags", verifyJWT, verifyAdmin, async (req, res) => {
      const { name } = req.body;

      if (!name || typeof name !== "string") {
        return res.status(400).send({ error: "Invalid tag name" });
      }

      try {
        const existing = await tagsCollection.findOne({
          name: { $regex: `^${name}$`, $options: "i" },
        });

        if (existing) {
          return res.status(409).send({ message: "Tag already exists" });
        }

        const result = await tagsCollection.insertOne({
          name: name.trim(),
          createdAt: new Date(),
        });

        res.send({ success: true, insertedId: result.insertedId });
      } catch (err) {
        console.error("Failed to create tag:", err);
        res.status(500).send({ error: "Failed to create tag" });
      }
    });

    // Get admin stats
    app.get("/admin/stats", verifyJWT, verifyAdmin, async (req, res) => {
      try {
        const totalUsers = await usersCollection.countDocuments();
        const totalPosts = await postsCollection.countDocuments();
        const totalComments = await commentsCollection.countDocuments();

        res.send({ totalUsers, totalPosts, totalComments });
      } catch (err) {
        res.status(500).send({ error: "Failed to fetch admin stats" });
      }
    });

    // Add to your existing Express server
    app.get("/challenges", async (req, res) => {
      try {
        const challenges = await db
          .collection("challenges")
          .find()
          .sort({ createdAt: -1 }) // Newest first
          .toArray();

        res.json(challenges);
      } catch (err) {
        console.error("Failed to fetch challenges:", err);
        res.status(500).json({ error: "Failed to fetch coding challenges" });
      }
    });

    // Add to your existing Express server
    app.patch("/challenges/:id/participate", verifyJWT, async (req, res) => {
      try {
        const challengeId = req.params.id;
        const userId = req.user.email; // Using email as user identifier

        // Check if user already participated
        const alreadyParticipated = await db
          .collection("challenge_participants")
          .findOne({ challengeId, userId });

        if (alreadyParticipated) {
          return res.status(400).json({ message: "Already participated" });
        }

        // Record participation
        await db.collection("challenge_participants").insertOne({
          challengeId,
          userId,
          participatedAt: new Date(),
        });

        // Increment participation count
        const result = await db
          .collection("challenges")
          .updateOne(
            { _id: new ObjectId(challengeId) },
            { $inc: { participants: 1 } }
          );

        if (result.modifiedCount === 0) {
          return res.status(404).json({ error: "Challenge not found" });
        }

        res.json({ success: true });
      } catch (err) {
        console.error("Participation error:", err);
        res.status(500).json({ error: "Failed to record participation" });
      }
    });

    // Base route
    app.get("/", (req, res) => {
      res.send("ThinkHub server is thinking");
    });

    // Start the server
    app.listen(port, () => console.log(`Server running on port ${port}`));
  } catch (err) {
    console.error("Error connecting to MongoDB:", err);
  }
}

run();
