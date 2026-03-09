import { initAuth, login, register, logout, currentUser, loginWithGoogle, getUserProfile, getUserOrders, resetPassword } from './auth.js';
import { getProducts, renderProductCard } from './products.js';
import { addToCart, getCart, removeFromCart, checkoutCart } from './cart.js';
import { toggleWishlistDB, getWishlistDB } from './wishlist.js';
import { db, storage } from './firebase.js';
import { ref, push, onValue, set, update, get, child } from "firebase/database";
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

window.showNotification = function(message, type = 'success', playSound = false) {
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.className = 'toast-container';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span>${message}</span>`;
    
    container.appendChild(toast);
    
    // Play sound
    if (playSound) {
        const audio = document.getElementById('notification-sound');
        if (audio) {
            audio.currentTime = 0;
            audio.play().catch(e => console.log("Audio play prevented by browser policy"));
        }
    }
    
    setTimeout(() => toast.classList.add('show'), 10);
    
    const duration = type === 'info' ? 5000 : 3000;
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 400);
    }, duration);
};

const app = {
    products: [],
    wishlist: {},
    currentSearch: '',
    authInitialized: false,
    chatMode: 'ai', // 'ai' or 'admin'
    
    formatError(errorMsg) {
        if (!errorMsg) return "An unknown error occurred.";
        
        // Firebase specific error mapping
        if (errorMsg.includes('auth/email-already-in-use')) {
            return "This email is already registered. Please login instead.";
        }
        if (errorMsg.includes('auth/invalid-credential') || errorMsg.includes('auth/wrong-password') || errorMsg.includes('auth/user-not-found')) {
            return "Invalid email or password. Please try again.";
        }
        if (errorMsg.includes('auth/weak-password')) {
            return "Password is too weak. Please use at least 6 characters.";
        }
        if (errorMsg.includes('auth/invalid-email')) {
            return "Please enter a valid email address.";
        }
        if (errorMsg.includes('auth/network-request-failed')) {
            return "Network error. Please check your connection.";
        }
        if (errorMsg.includes('auth/too-many-requests')) {
            return "Too many attempts. Please try again later.";
        }
        
        return errorMsg;
    },
    
    async init() {
        // Setup navigation
        window.addEventListener('hashchange', this.handleRoute.bind(this));
        
        // Setup Auth listener
        initAuth((user) => {
            if (!this.authInitialized) {
                this.authInitialized = true;
                this.handleRoute(); // Re-trigger route once auth is known
            }
            this.onUserChange(user);
        });
        
        // Fetch products and wishlist
        const data = await getProducts();
        this.products = data.products;
        this.wishlist = await getWishlistDB();
        
        // Initial route
        this.handleRoute();
        
        // Setup global click handlers for logout
        document.getElementById('nav-logout').addEventListener('click', (e) => {
            e.preventDefault();
            logout();
            this.navigate('home');
        });

        // Mobile menu toggle
        const menuBtn = document.getElementById('mobile-menu-btn');
        const navMenu = document.getElementById('nav-menu');
        const navOverlay = document.getElementById('nav-overlay');
        
        if (menuBtn && navMenu && navOverlay) {
            const toggleMenu = () => {
                navMenu.classList.toggle('show');
                navOverlay.classList.toggle('hidden');
            };

            menuBtn.addEventListener('click', toggleMenu);
            navOverlay.addEventListener('click', toggleMenu);
            
            // Close mobile menu when clicking a link
            navMenu.querySelectorAll('a').forEach(link => {
                link.addEventListener('click', (e) => {
                    // Don't close if clicking profile button while logged in
                    if (link.id === 'nav-profile' && currentUser) {
                        return;
                    }
                    navMenu.classList.remove('show');
                    navOverlay.classList.add('hidden');
                });
            });
        }

        // Profile dropdown toggle
        const profileBtn = document.getElementById('nav-profile');
        const profileDropdown = document.getElementById('profile-dropdown');
        if (profileBtn && profileDropdown) {
            profileBtn.addEventListener('click', (e) => {
                // Only prevent default if it's not a link to login
                if (!currentUser) return;
                e.preventDefault();
                profileDropdown.classList.toggle('hidden');
            });
            
            // Close dropdown when clicking outside
            document.addEventListener('click', (e) => {
                if (!profileBtn.contains(e.target) && !profileDropdown.contains(e.target)) {
                    profileDropdown.classList.add('hidden');
                }
            });
        }

        // Setup search bar
        const searchInput = document.getElementById('nav-search');
        searchInput.addEventListener('keyup', (e) => {
            this.currentSearch = e.target.value.toLowerCase();
            if (e.key === 'Enter') {
                if (window.location.hash !== '#shop') {
                    this.navigate('shop');
                } else {
                    this.applyFilters();
                }
            } else if (window.location.hash === '#shop') {
                this.applyFilters();
            }
        });

        // Close modal when clicking outside
        const modal = document.getElementById('product-modal');
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.closeProductModal();
                }
            });
        }
    },
    
    navigate(route) {
        window.location.hash = route;
    },
    
    async likeProduct(productId) {
        if (!currentUser) return showNotification('Please login to like', 'error');
        const likeRef = ref(db, `products/${productId}/likes/${currentUser.uid}`);
        const snapshot = await get(likeRef);
        if (snapshot.exists()) {
            await set(likeRef, null); // Unlike
            showNotification('Unliked!');
        } else {
            await set(likeRef, true); // Like
            showNotification('Liked!');
        }
    },
    
    async shareProduct(productId) {
        const shareRef = ref(db, `products/${productId}/shares`);
        const snapshot = await get(shareRef);
        const currentShares = snapshot.val() || 0;
        await set(shareRef, currentShares + 1);
        showNotification('Shared!');
    },
    
    toggleComments(productId) {
        const section = document.getElementById(`comment-section-${productId}`);
        section.style.display = section.style.display === 'none' ? 'block' : 'none';
        if (section.style.display === 'block') {
            this.loadComments(productId);
        }
    },
    
    async loadComments(productId) {
        const list = document.getElementById(`comments-list-${productId}`);
        const countEl = document.getElementById(`comment-count-${productId}`);
        const commentsRef = ref(db, `products/${productId}/comments`);
        onValue(commentsRef, (snapshot) => {
            list.innerHTML = '';
            const comments = snapshot.val();
            const count = comments ? Object.keys(comments).length : 0;
            if (countEl) countEl.innerText = count;
            
            if (comments) {
                Object.entries(comments).forEach(([id, comment]) => {
                    const div = document.createElement('div');
                    div.style.padding = "8px 0";
                    div.style.borderBottom = "1px solid #eee";
                    div.style.display = "flex";
                    div.style.justifyContent = "space-between";
                    div.style.alignItems = "center";
                    
                    let deleteBtn = '';
                    if (currentUser && currentUser.uid === comment.userId) {
                        deleteBtn = `<button onclick="app.deleteComment('${productId}', '${id}')" style="background: none; border: none; color: #ef4444; font-size: 12px; cursor: pointer;">Delete</button>`;
                    }
                    
                    div.innerHTML = `<div><strong style="color: #333;">${comment.userName.split('@')[0]}</strong>: ${comment.text}</div> ${deleteBtn}`;
                    list.appendChild(div);
                });
            }
        });
    },
    
    async deleteComment(productId, commentId) {
        if (!confirm('Are you sure you want to delete this comment?')) return;
        const commentRef = ref(db, `products/${productId}/comments/${commentId}`);
        await set(commentRef, null);
        showNotification('Comment deleted!');
    },

    async addProduct(product) {
        try {
            const response = await fetch('/api/products', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(product)
            });
            if (!response.ok) throw new Error('Failed to add product');
            const data = await getProducts();
            this.products = data.products;
            this.loadAdminProducts();
            this.resetAdminForm();
            showNotification('Product added successfully!');
        } catch (error) {
            console.error(error);
            showNotification('Error adding product', 'error');
        }
    },

    async updateProduct(id, product) {
        try {
            const response = await fetch(`/api/products/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(product)
            });
            if (!response.ok) throw new Error('Failed to update product');
            const data = await getProducts();
            this.products = data.products;
            this.loadAdminProducts();
            this.resetAdminForm();
            showNotification('Product updated successfully!');
        } catch (error) {
            console.error(error);
            showNotification('Error updating product', 'error');
        }
    },

    editProduct(id) {
        const product = this.products.find(p => p.id === id);
        if (!product) return;
        
        document.getElementById('prod-id').value = product.id;
        document.getElementById('prod-name').value = product.name;
        document.getElementById('prod-desc').value = product.description || '';
        document.getElementById('prod-price').value = product.price;
        document.getElementById('prod-stock').value = product.stock || 0;
        document.getElementById('prod-category').value = product.category;
        document.getElementById('prod-image-url').value = product.image || '';
        
        document.getElementById('admin-form-title').innerText = 'Edit Product';
        document.getElementById('admin-submit-btn').innerText = 'Update Product';
        document.getElementById('admin-cancel-btn').style.display = 'block';
        
        window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    resetAdminForm() {
        const form = document.getElementById('add-product-form');
        if (form) form.reset();
        document.getElementById('prod-id').value = '';
        document.getElementById('admin-form-title').innerText = 'Add New Product';
        document.getElementById('admin-submit-btn').innerText = 'Add Product';
        document.getElementById('admin-cancel-btn').style.display = 'none';
    },

    async loadAdminProducts() {
        const grid = document.getElementById('admin-product-grid');
        if (!grid) return;
        grid.innerHTML = 'Loading...';
        try {
            const data = await getProducts();
            const products = data.products;
            grid.innerHTML = '';
            if (products && products.length > 0) {
                products.forEach((product) => {
                    const div = document.createElement('div');
                    div.className = 'product-card';
                    div.innerHTML = `
                        <img src="${product.image || 'https://picsum.photos/seed/'+product.name.replace(/\s/g, '')+'/150/150'}" alt="${product.name}" style="width: 100%; height: 150px; object-fit: cover;">
                        <div style="padding: 10px;">
                            <h4>${product.name}</h4>
                            <p>৳ ${product.price}</p>
                            <p style="font-size: 0.8em; color: #64748b;">Stock: ${product.stock || 0}</p>
                            <div style="display: flex; gap: 5px; margin-top: 10px;">
                                <button class="btn btn-outline" style="flex: 1; padding: 5px;" onclick="app.editProduct('${product.id}')">Edit</button>
                                <button class="btn btn-danger" style="flex: 1; padding: 5px;" onclick="app.deleteProduct('${product.id}')">Delete</button>
                            </div>
                        </div>
                    `;
                    grid.appendChild(div);
                });
            } else {
                grid.innerHTML = '<p>No products found.</p>';
            }
        } catch (error) {
            console.error(error);
            grid.innerHTML = '<p>Error loading products.</p>';
        }
    },

    async deleteProduct(productId) {
        if (!confirm('Are you sure you want to delete this product?')) return;
        try {
            const response = await fetch(`/api/products/${productId}`, {
                method: 'DELETE'
            });
            if (!response.ok) throw new Error('Failed to delete product');
            const data = await getProducts();
            this.products = data.products;
            this.loadAdminProducts();
            showNotification('Product deleted!');
        } catch (error) {
            console.error(error);
            showNotification('Error deleting product', 'error');
        }
    },
    
    async addToCart(productId) {
        if (!currentUser) return showNotification('Please login to add to cart', 'error');
        await addToCart(productId);
        showNotification('Added to cart successfully!', 'success');
        // Professional UI feedback
        const cartIcon = document.getElementById('cart-icon');
        if (cartIcon) {
            cartIcon.classList.add('animate-bounce');
            setTimeout(() => cartIcon.classList.remove('animate-bounce'), 1000);
        }
    },
    
    logoutUser() {
        logout();
        this.navigate('home');
    },
    
    handleRoute() {
        const hash = window.location.hash.substring(1) || 'home';
        
        // Hide/Show Navbar and Footer for messages and cart page
        const navbar = document.querySelector('.navbar');
        const footer = document.querySelector('.footer');
        if (hash === 'messages' || hash === 'cart') {
            if (navbar) navbar.style.display = 'none';
            if (footer) footer.style.display = 'none';
        } else {
            if (navbar) navbar.style.display = 'flex';
            if (footer) footer.style.display = 'block';
        }
        
        // Update Bottom Nav Active State
        document.querySelectorAll('.bottom-nav-item').forEach(item => {
            item.classList.remove('active');
        });
        const activeItem = document.getElementById(`bottom-nav-${hash}`);
        if (activeItem) {
            activeItem.classList.add('active');
        }
        
        const user = currentUser;

        // Enforce Admin Route
        if (hash.startsWith('admin')) {
            if (!user || user.email !== 'islammdnahidul407@gmail.com') {
                if (this.authInitialized) {
                    showNotification('Access Denied. Admins only.', 'error', true);
                    this.navigate('home');
                }
                return;
            }
        }
        
        const mainContent = document.getElementById('main-content');
        
        // Clear content
        mainContent.innerHTML = '';
        
        // Load template
        const template = document.getElementById(`tpl-${hash}`);
        if (template) {
            mainContent.appendChild(template.content.cloneNode(true));
            this.initSection(hash);
        } else {
            // Fallback to home
            this.navigate('home');
        }
    },
    
    async onUserChange(user) {
        const loginLink = document.getElementById('nav-login');
        const logoutLink = document.getElementById('nav-logout');
        const adminLink = document.getElementById('nav-admin');
        const profileLink = document.getElementById('nav-profile-link');
        
        if (user) {
            loginLink.classList.add('hidden');
            logoutLink.classList.remove('hidden');
            if (profileLink) profileLink.classList.remove('hidden');
            
            // Show admin link if email matches
            if (user.email === 'islammdnahidul407@gmail.com' && adminLink) {
                adminLink.classList.remove('hidden');
            } else if (adminLink) {
                adminLink.classList.add('hidden');
            }
            
        } else {
            loginLink.classList.remove('hidden');
            logoutLink.classList.add('hidden');
            if (adminLink) adminLink.classList.add('hidden');
            if (profileLink) profileLink.classList.add('hidden');
        }
        
        this.wishlist = await getWishlistDB();
        this.updateCartCount();
        
        // Re-render current section to update wishlist icons
        const hash = window.location.hash.substring(1) || 'home';
        if (['home', 'shop', 'offers', 'wishlist'].includes(hash)) {
            this.handleRoute();
        }
    },
    
    async initSection(section) {
        if (section === 'admin-products') {
            this.loadAdminProducts();
            document.getElementById('add-product-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('prod-id').value;
                const name = document.getElementById('prod-name').value;
                const description = document.getElementById('prod-desc').value;
                const price = parseFloat(document.getElementById('prod-price').value);
                const stock = parseInt(document.getElementById('prod-stock').value);
                const category = document.getElementById('prod-category').value;
                const imageUrl = document.getElementById('prod-image-url').value;
                
                const productData = { name, description, price, stock, category, image: imageUrl };
                
                if (id) {
                    await this.updateProduct(id, productData);
                } else {
                    await this.addProduct(productData);
                }
            });
        }
        if (section === 'home') {
            const grid = document.getElementById('featured-grid');
            const homeSearchInput = document.getElementById('home-search-input');
            const homeSearchBtn = document.getElementById('home-search-btn');
            const homeSearchBack = document.getElementById('home-search-back');
            const title = document.querySelector('.featured-offers h2');

            const renderHomeProducts = (query = '') => {
                let productsToRender = [];
                if (query) {
                    productsToRender = this.products.filter(p => p.name.toLowerCase().includes(query));
                    if (title) title.innerText = `Results for "${query}"`;
                    if (homeSearchBack) homeSearchBack.style.display = 'flex';
                } else {
                    productsToRender = this.products.slice(0, 6);
                    if (title) title.innerText = 'Featured Offers';
                    if (homeSearchBack) homeSearchBack.style.display = 'none';
                }

                if (productsToRender.length > 0) {
                    grid.innerHTML = productsToRender.map(p => renderProductCard(p, !!this.wishlist[p.id])).join('');
                } else {
                    grid.innerHTML = '<p style="grid-column: 1/-1; text-align: center; padding: 40px; color: #64748b;">No products found matching your search.</p>';
                }
            };

            renderHomeProducts();

            if (homeSearchInput && homeSearchBtn) {
                homeSearchBtn.addEventListener('click', () => {
                    renderHomeProducts(homeSearchInput.value.toLowerCase());
                });
                homeSearchInput.addEventListener('keyup', (e) => {
                    if (e.key === 'Enter') {
                        renderHomeProducts(homeSearchInput.value.toLowerCase());
                    }
                });
            }

            if (homeSearchBack) {
                homeSearchBack.addEventListener('click', () => {
                    homeSearchInput.value = '';
                    renderHomeProducts();
                });
            }
        } 
        else if (section === 'shop') {
            // Set search input value if any
            document.getElementById('nav-search').value = this.currentSearch;
            this.applyFilters();
        }
        else if (section === 'offers') {
            const grid = document.getElementById('offers-grid');
            const offers = this.products.filter(p => p.discount > 0);
            grid.innerHTML = offers.map(p => renderProductCard(p, !!this.wishlist[p.id])).join('');
        }
        else if (section === 'wishlist') {
            const grid = document.getElementById('wishlist-grid');
            const wlProducts = this.products.filter(p => this.wishlist[p.id]);
            if (wlProducts.length > 0) {
                grid.innerHTML = wlProducts.map(p => renderProductCard(p, true)).join('');
            } else {
                grid.innerHTML = '<p style="grid-column: 1/-1; text-align: center;">Your wishlist is empty.</p>';
            }
        }
        else if (section === 'cart') {
            this.renderCart();
        }
        else if (section === 'login') {
            document.getElementById('login-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const email = document.getElementById('login-email').value;
                const password = document.getElementById('login-password').value;
                const res = await login(email, password);
                if (res.success) {
                    showNotification('Login successful.', 'success', true);
                    if (email === 'islammdnahidul407@gmail.com') {
                        this.navigate('admin');
                    } else {
                        this.navigate('home');
                    }
                } else {
                    showNotification(this.formatError(res.error), 'error', true);
                    if (res.error.includes('verify your email')) {
                        this.navigate('verify-email');
                    }
                }
            });
            
            document.getElementById('btn-google-login').addEventListener('click', async () => {
                const res = await loginWithGoogle();
                if (res.success) {
                    showNotification('Google Login successful.', 'success', true);
                    if (currentUser && currentUser.email === 'islammdnahidul407@gmail.com') {
                        this.navigate('admin');
                    } else {
                        this.navigate('home');
                    }
                } else {
                    showNotification(this.formatError(res.error), 'error', true);
                }
            });
        }
        else if (section === 'register') {
            document.getElementById('register-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const name = document.getElementById('reg-name').value;
                const email = document.getElementById('reg-email').value;
                const password = document.getElementById('reg-password').value;
                const res = await register(name, email, password);
                if (res.success) {
                    showNotification(res.message, 'success', true);
                    this.navigate('verify-email');
                } else {
                    showNotification(this.formatError(res.error), 'error', true);
                }
            });
            
            document.getElementById('btn-google-register').addEventListener('click', async () => {
                const res = await loginWithGoogle();
                if (res.success) {
                    showNotification('Google Signup successful.', 'success', true);
                    this.navigate('home');
                } else {
                    showNotification(this.formatError(res.error), 'error', true);
                }
            });
        }
        else if (section === 'verify-email') {
            const gmailBtn = document.getElementById('btn-open-gmail');
            if (gmailBtn) {
                gmailBtn.addEventListener('click', () => {
                    // Open Gmail spam folder directly
                    window.open('https://mail.google.com/mail/u/0/#spam', '_blank');
                });
            }
        }
        else if (section === 'reset-password-sent') {
            const gmailBtn = document.getElementById('btn-open-gmail-reset');
            if (gmailBtn) {
                gmailBtn.addEventListener('click', () => {
                    // Open Gmail spam folder directly
                    window.open('https://mail.google.com/mail/u/0/#spam', '_blank');
                });
            }
        }
        else if (section === 'forgot-password') {
            document.getElementById('forgot-password-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const email = document.getElementById('reset-email').value;
                const res = await resetPassword(email);
                if (res.success) {
                    showNotification(res.message, 'success', true);
                    this.navigate('reset-password-sent');
                } else {
                    showNotification(this.formatError(res.error), 'error', true);
                }
            });
        }
        else if (section === 'profile') {
            if (!currentUser) {
                this.navigate('login');
                return;
            }
            this.renderProfile();
        }
        else if (section === 'admin-chats') {
            this.initAdminChats();
        }
    },

    initAdminChats() {
        const chatList = document.getElementById('admin-chat-list');
        const chatView = document.getElementById('admin-chat-view');
        const chatMessages = document.getElementById('admin-chat-messages');
        const chatInput = document.getElementById('admin-chat-input');
        const chatSend = document.getElementById('admin-chat-send');
        const toggleModeBtn = document.getElementById('toggle-chat-mode');

        chatList.style.display = 'block';
        chatView.style.display = 'none';
        chatList.innerHTML = '<h3>Loading chats...</h3>';

        const chatsRef = ref(db, 'chats');
        onValue(chatsRef, (snapshot) => {
            const chats = snapshot.val();
            chatList.innerHTML = '<h3>Active Chats</h3>';
            if (chats) {
                Object.keys(chats).forEach(userId => {
                    const messages = chats[userId];
                    const lastMessage = Object.values(messages).pop();
                    const div = document.createElement('div');
                    div.style.padding = '15px';
                    div.style.marginBottom = '10px';
                    div.style.cursor = 'pointer';
                    div.style.background = '#ffffff';
                    div.style.borderRadius = '10px';
                    div.style.boxShadow = '0 2px 4px rgba(0,0,0,0.05)';
                    div.innerHTML = `<strong>User: ${userId}</strong><br><small style="color: #64748b;">${lastMessage ? lastMessage.text : 'No messages'}</small>`;
                    div.onclick = () => this.openAdminChat(userId);
                    chatList.appendChild(div);
                });
            } else {
                chatList.innerHTML = '<h3>No active chats</h3>';
            }
        }, { onlyOnce: true });
    },

    openAdminChat(userId) {
        const chatList = document.getElementById('admin-chat-list');
        const chatView = document.getElementById('admin-chat-view');
        const chatMessages = document.getElementById('admin-chat-messages');
        const chatInput = document.getElementById('admin-chat-input');
        const chatSend = document.getElementById('admin-chat-send');
        const toggleModeBtn = document.getElementById('toggle-chat-mode');

        chatList.style.display = 'none';
        chatView.style.display = 'block';
        chatMessages.innerHTML = '';

        const chatRef = ref(db, 'chats/' + userId);
        const modeRef = ref(db, 'chat_config/mode/' + userId);

        onValue(chatRef, (snapshot) => {
            chatMessages.innerHTML = '';
            const messages = snapshot.val();
            if (messages) {
                Object.values(messages).forEach(msg => {
                    const div = document.createElement('div');
                    div.style.marginBottom = '10px';
                    div.style.textAlign = msg.sender === 'user' ? 'left' : 'right';
                    div.innerHTML = `<span style="background: ${msg.sender === 'user' ? '#e2e8f0' : '#3b82f6'}; color: ${msg.sender === 'user' ? 'black' : 'white'}; padding: 8px; border-radius: 8px;">${msg.text}</span>`;
                    chatMessages.appendChild(div);
                });
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }
        });

        chatSend.onclick = async () => {
            const text = chatInput.value;
            if (!text) return;
            chatInput.value = '';
            await push(chatRef, { text, sender: 'admin', timestamp: Date.now() });
        };

        onValue(modeRef, (snapshot) => {
            const mode = snapshot.val() || 'ai';
            toggleModeBtn.innerText = `Current Mode: ${mode.toUpperCase()} (Switch to ${mode === 'ai' ? 'ADMIN' : 'AI'})`;
            toggleModeBtn.onclick = async () => {
                const newMode = mode === 'ai' ? 'admin' : 'ai';
                await set(modeRef, newMode);
            };
        });
    },

    openAdminChat(userId) {
        const chatList = document.getElementById('admin-chat-list');
        const chatView = document.getElementById('admin-chat-view');
        const chatMessages = document.getElementById('admin-chat-messages');
        const chatInput = document.getElementById('admin-chat-input');
        const chatSend = document.getElementById('admin-chat-send');
        const toggleModeBtn = document.getElementById('toggle-chat-mode');

        chatList.style.display = 'none';
        chatView.style.display = 'block';
        chatMessages.innerHTML = '';

        const chatRef = ref(db, 'chats/' + userId);
        const modeRef = ref(db, 'chat_config/mode/' + userId);

        onValue(chatRef, (snapshot) => {
            chatMessages.innerHTML = '';
            const messages = snapshot.val();
            if (messages) {
                Object.values(messages).forEach(msg => {
                    const div = document.createElement('div');
                    div.style.marginBottom = '10px';
                    div.style.textAlign = msg.sender === 'user' ? 'left' : 'right';
                    div.innerHTML = `<span style="background: ${msg.sender === 'user' ? '#e2e8f0' : '#3b82f6'}; color: ${msg.sender === 'user' ? 'black' : 'white'}; padding: 8px; border-radius: 8px;">${msg.text}</span>`;
                    chatMessages.appendChild(div);
                });
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }
        });

        chatSend.onclick = async () => {
            const text = chatInput.value;
            if (!text) return;
            chatInput.value = '';
            await push(chatRef, { text, sender: 'admin', timestamp: Date.now() });
        };

        onValue(modeRef, (snapshot) => {
            const mode = snapshot.val() || 'ai';
            toggleModeBtn.innerText = `Current Mode: ${mode.toUpperCase()} (Switch to ${mode === 'ai' ? 'ADMIN' : 'AI'})`;
            toggleModeBtn.onclick = async () => {
                const newMode = mode === 'ai' ? 'admin' : 'ai';
                await set(modeRef, newMode);
            };
        });
    },

    initChat() {
        const chatMessages = document.getElementById('chat-messages');
        const chatInput = document.getElementById('chat-input');
        const chatSend = document.getElementById('chat-send');
        
        const chatRef = ref(db, 'chats/' + currentUser.uid);
        const modeRef = ref(db, 'chat_config/mode/' + currentUser.uid);
        
        onValue(chatRef, (snapshot) => {
            chatMessages.innerHTML = '';
            const messages = snapshot.val();
            if (messages) {
                Object.values(messages).forEach(msg => {
                    const div = document.createElement('div');
                    div.style.marginBottom = '15px';
                    div.style.textAlign = msg.sender === 'user' ? 'right' : 'left';
                    div.innerHTML = `<span style="display: inline-block; background: ${msg.sender === 'user' ? '#3b82f6' : '#ffffff'}; color: ${msg.sender === 'user' ? 'white' : '#333'}; padding: 12px 16px; border-radius: 15px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); max-width: 80%;">${msg.text}</span>`;
                    chatMessages.appendChild(div);
                });
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }
        });

        chatSend.onclick = async () => {
            const text = chatInput.value;
            if (!text) return;
            chatInput.value = '';
            
            await push(chatRef, { text, sender: 'user', timestamp: Date.now() });
            
            // Check mode
            onValue(modeRef, async (snapshot) => {
                const mode = snapshot.val() || 'ai';
                if (mode === 'ai') {
                    this.handleAIResponse(text);
                }
            }, { onlyOnce: true });
        };
    },

    async handleAIResponse(userMessage) {
        const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: userMessage,
            config: {
                systemInstruction: "You are a helpful customer support assistant for Radiant Traders. Keep responses concise.",
            },
        });
        
        const chatRef = ref(db, 'chats/' + currentUser.uid);
        await push(chatRef, { text: response.text, sender: 'ai', timestamp: Date.now() });
    },
    
    async renderProfile() {
        if (!currentUser) return;
        
        const nameEl = document.getElementById('profile-name');
        const emailEl = document.getElementById('profile-email');
        const dateEl = document.getElementById('profile-date');
        const adminBtn = document.getElementById('profile-admin-btn');
        
        if (!nameEl || !emailEl) return;

        emailEl.textContent = currentUser.email;
        if (dateEl) {
            dateEl.textContent = currentUser.metadata.creationTime ? new Date(currentUser.metadata.creationTime).toLocaleDateString() : 'N/A';
        }
        
        // Show admin button if email matches
        if (currentUser.email === 'islammdnahidul407@gmail.com' && adminBtn) {
            adminBtn.style.display = 'block';
        }

        // Fetch profile
        const profile = await getUserProfile(currentUser.uid);
        if (profile) {
            nameEl.textContent = profile.name || currentUser.displayName || 'User';
        } else {
            nameEl.textContent = currentUser.displayName || 'User';
        }
    },

    async applyFilters(page = 1) {
        if (window.location.hash !== '#shop') return;
        
        const category = document.getElementById('filter-category')?.value || 'all';
        const sort = document.getElementById('sort-options')?.value || 'newest';
        const search = document.getElementById('shop-search-input')?.value || this.currentSearch || '';
        const minPrice = document.getElementById('filter-min-price')?.value || '';
        const maxPrice = document.getElementById('filter-max-price')?.value || '';
        
        const grid = document.getElementById('shop-grid');
        const loading = document.getElementById('shop-loading');
        const empty = document.getElementById('shop-empty');
        const pagination = document.getElementById('shop-pagination');
        
        if (grid) grid.style.display = 'none';
        if (empty) empty.style.display = 'none';
        if (pagination) pagination.style.display = 'none';
        if (loading) loading.style.display = 'block';
        
        try {
            const data = await getProducts({ category, search, sort, minPrice, maxPrice, page, limit: 12 });
            
            if (loading) loading.style.display = 'none';
            
            if (data.products && data.products.length > 0) {
                if (grid) {
                    grid.style.display = 'grid';
                    grid.innerHTML = data.products.map(p => renderProductCard(p, !!this.wishlist[p.id])).join('');
                }
                
                if (pagination && data.totalPages > 1) {
                    pagination.style.display = 'flex';
                    let paginationHtml = '';
                    
                    if (data.page > 1) {
                        paginationHtml += `<button class="btn btn-outline" onclick="app.applyFilters(${data.page - 1})">Previous</button>`;
                    }
                    
                    for (let i = 1; i <= data.totalPages; i++) {
                        if (i === data.page) {
                            paginationHtml += `<button class="btn" style="background: var(--primary-color); color: white;">${i}</button>`;
                        } else {
                            paginationHtml += `<button class="btn btn-outline" onclick="app.applyFilters(${i})">${i}</button>`;
                        }
                    }
                    
                    if (data.page < data.totalPages) {
                        paginationHtml += `<button class="btn btn-outline" onclick="app.applyFilters(${data.page + 1})">Next</button>`;
                    }
                    
                    pagination.innerHTML = paginationHtml;
                }
            } else {
                if (empty) empty.style.display = 'block';
            }
        } catch (error) {
            console.error(error);
            if (loading) loading.style.display = 'none';
            if (empty) {
                empty.style.display = 'block';
                empty.querySelector('h3').innerText = 'Error loading products';
                empty.querySelector('p').innerText = 'Please try again later.';
            }
        }
    },

    resetFilters() {
        if (document.getElementById('filter-category')) document.getElementById('filter-category').value = 'all';
        if (document.getElementById('sort-options')) document.getElementById('sort-options').value = 'newest';
        if (document.getElementById('shop-search-input')) document.getElementById('shop-search-input').value = '';
        if (document.getElementById('filter-min-price')) document.getElementById('filter-min-price').value = '';
        if (document.getElementById('filter-max-price')) document.getElementById('filter-max-price').value = '';
        this.currentSearch = '';
        this.applyFilters();
    },

    async toggleWishlist(productId) {
        if (!currentUser) {
            showNotification('Please login to add to wishlist', 'info');
            this.navigate('login');
            return;
        }

        const isAdded = await toggleWishlistDB(productId);
        if (isAdded) {
            this.wishlist[productId] = true;
            showNotification('Added to wishlist', 'success');
        } else {
            delete this.wishlist[productId];
            showNotification('Removed from wishlist', 'info');
        }
        
        // Re-render current section to update UI
        const hash = window.location.hash.substring(1) || 'home';
        if (hash === 'shop') {
            this.applyFilters();
        } else {
            this.initSection(hash);
        }
    },
    
    async addToCart(productId) {
        if (!currentUser) {
            showNotification('Please login to add to cart', 'info');
            this.navigate('login');
            return;
        }

        await addToCart(productId, 1);
        this.updateCartCount();
        showNotification('Added to cart!', 'success');
    },
    
    async updateCartCount() {
        const cart = await getCart();
        let count = 0;
        for (const key in cart) {
            count += cart[key].quantity || cart[key]; // handle both DB and local format
        }
        
        // Update Top Nav Badge
        const badgeTop = document.getElementById('cart-badge');
        if (badgeTop) {
            badgeTop.innerText = count;
            badgeTop.style.display = count > 0 ? 'flex' : 'none';
        }

        // Update Bottom Nav Badge
        const badgeBottom = document.getElementById('cart-badge-bottom');
        if (badgeBottom) {
            badgeBottom.innerText = count;
            badgeBottom.style.display = count > 0 ? 'flex' : 'none';
        }
    },
    
    async renderCart() {
        const cart = await getCart();
        const cartItemsContainer = document.getElementById('cart-items');
        const cartTotalEl = document.getElementById('cart-total');
        
        if (Object.keys(cart).length === 0) {
            cartItemsContainer.innerHTML = '<p>Your cart is empty.</p>';
            cartTotalEl.innerText = '৳ 0';
            return;
        }
        
        let html = '';
        let total = 0;
        
        for (const productId in cart) {
            const qty = cart[productId].quantity || cart[productId];
            const product = this.products.find(p => p.id === productId);
            
            if (product) {
                total += product.price * qty;
                html += `
                    <div class="cart-item">
                        <img src="${product.image || 'https://picsum.photos/seed/'+product.name.replace(/\s/g, '')+'/50/50'}" class="cart-item-img" alt="${product.name}">
                        <div class="cart-item-details">
                            <div class="cart-item-name">${product.name}</div>
                            <div class="cart-item-price">৳ ${product.price} x ${qty}</div>
                        </div>
                        <div class="cart-item-actions">
                            <button class="btn" onclick="app.removeFromCart('${productId}')">Remove</button>
                        </div>
                    </div>
                `;
            }
        }
        
        cartItemsContainer.innerHTML = html;
        cartTotalEl.innerText = `৳ ${total}`;
    },
    
    async removeFromCart(productId) {
        await removeFromCart(productId);
        this.renderCart();
        this.updateCartCount();
    },

    async checkout() {
        if (!currentUser) {
            showNotification('Please login to checkout', 'info');
            this.navigate('login');
            return;
        }

        const cartTotalEl = document.getElementById('cart-total');
        if (!cartTotalEl) return;
        
        const totalText = cartTotalEl.innerText.replace('৳ ', '');
        const totalAmount = parseFloat(totalText);
        
        if (totalAmount <= 0) {
            showNotification('Your cart is empty', 'error');
            return;
        }

        const res = await checkoutCart(totalAmount);
        if (res.success) {
            showNotification('Order placed successfully!', 'success');
            this.updateCartCount();
            this.navigate('profile');
        } else {
            showNotification(this.formatError(res.error), 'error');
        }
    },

    viewProductDetails(productId) {
        const product = this.products.find(p => p.id === productId);
        if (!product) return;

        const modal = document.getElementById('product-modal');
        const detailsContainer = document.getElementById('modal-product-details');
        
        if (!modal || !detailsContainer) return;

        const discountHtml = product.discount ? `<span class="discount">-${product.discount}%</span>` : '';
        const oldPriceHtml = product.old_price ? `<span class="old-price" style="text-decoration: line-through; color: #94a3b8; margin-right: 10px;">৳ ${product.old_price}</span>` : '';

        // Generate stars
        const rating = Math.round(product.rating || 0);
        let stars = '';
        for(let i=1; i<=5; i++) {
            stars += i <= rating ? '★' : '☆';
        }

        detailsContainer.innerHTML = `
            <img src="${product.image || 'https://picsum.photos/seed/'+product.name.replace(/\s/g, '')+'/400/300'}" alt="${product.name}" class="modal-product-img">
            <div class="modal-product-title">${product.name}</div>
            <div class="modal-product-price">
                ${oldPriceHtml} ৳ ${product.price} ${discountHtml}
            </div>
            <div style="color: #f59e0b; margin-bottom: 15px;">${stars} (${product.rating || 0})</div>
            <div class="modal-product-desc">
                ${product.description || 'No description available for this product. It is a great product that you will surely love.'}
            </div>
            
            <div class="product-actions-row" style="margin-top: 20px; display: flex; gap: 10px; justify-content: center;">
                <button class="btn btn-primary" style="flex: 0 1 120px;" onclick="app.addToCart('${product.id}'); app.closeProductModal();">Add to Cart</button>
                <button class="btn btn-secondary" style="flex: 0 1 120px;" onclick="app.buyNow('${product.id}'); app.closeProductModal();">Buy Now</button>
            </div>
            <div class="product-actions" style="display: flex; justify-content: space-around; padding: 20px 0; border-top: 1px solid #eee; margin-top: 20px;">
                <div style="display: flex; flex-direction: column; align-items: center; gap: 5px;">
                    <button onclick="app.likeProduct('${product.id}')" style="background: none; border: none; cursor: pointer; font-weight: bold; color: #3b82f6;">Like</button>
                    <span id="like-count-${product.id}" style="font-size: 12px; font-weight: bold; color: #333;">0</span>
                </div>
                <div style="display: flex; flex-direction: column; align-items: center; gap: 5px;">
                    <button onclick="app.toggleComments('${product.id}')" style="background: none; border: none; cursor: pointer; font-weight: bold; color: #333;">Comment</button>
                    <span id="comment-count-${product.id}" style="font-size: 12px; font-weight: bold; color: #333;">0</span>
                </div>
            </div>
            <div id="comment-section-${product.id}" style="display: none; padding: 15px; background: #f8fafc; border-radius: 10px; margin-top: 5px;">
                <div id="comments-list-${product.id}" style="margin-bottom: 15px; max-height: 200px; overflow-y: auto;"></div>
                <div style="display: flex; gap: 5px;">
                    <input type="text" id="comment-input-${product.id}" placeholder="Write a comment..." style="flex: 1; padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px;">
                    <button onclick="app.postComment('${product.id}')" style="padding: 8px 15px; background: #3b82f6; color: white; border: none; border-radius: 6px; cursor: pointer;">Post</button>
                </div>
            </div>
        `;

        // Add real-time listeners
        const likesRef = ref(db, `products/${productId}/likes`);
        onValue(likesRef, (snapshot) => {
            const likes = snapshot.val();
            const count = likes ? Object.keys(likes).length : 0;
            const el = document.getElementById(`like-count-${productId}`);
            if (el) el.innerText = count;
        });
        
        const sharesRef = ref(db, `products/${productId}/shares`);
        onValue(sharesRef, (snapshot) => {
            const count = snapshot.val() || 0;
            const el = document.getElementById(`share-count-${productId}`);
            if (el) el.innerText = count;
        });

        modal.classList.remove('hidden');
    },

    closeProductModal() {
        const modal = document.getElementById('product-modal');
        if (modal) {
            modal.classList.add('hidden');
        }
    },

    toggleLike(productId) {
        if (!currentUser) {
            showNotification('Please login to like products', 'error');
            this.navigate('login');
            return;
        }
        showNotification('Product liked!', 'success');
    },

    shareProduct(productId) {
        const url = window.location.href;
        if (navigator.share) {
            navigator.share({
                title: 'Check out this product!',
                url: url
            }).catch(console.error);
        } else {
            navigator.clipboard.writeText(url);
            showNotification('Link copied to clipboard!', 'success');
        }
    },

    buyNow(productId) {
        this.addToCart(productId);
        this.navigate('cart');
    }
};

// Expose app to window for inline onclick handlers
window.app = app;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
    app.init();
});

// Expose app to window for inline onclick handlers
window.app = app;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
    app.init();
});
