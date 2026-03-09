import { db } from './firebase.js';
import { ref, get, child, set } from "firebase/database";

export async function getProducts(params = {}) {
    try {
        const queryParams = new URLSearchParams(params).toString();
        const response = await fetch(`/api/products?${queryParams}`);
        if (!response.ok) throw new Error('Failed to fetch products');
        const data = await response.json();
        
        if (data.products.length === 0 && !params.search && !params.category) {
            await seedProducts();
            return await getProducts(params);
        }
        return data; // Return full object with pagination info
    } catch (error) {
        console.error(error);
        return { products: [], total: 0, page: 1, totalPages: 1 };
    }
}

async function seedProducts() {
    const sampleProducts = [
        { name: "Wireless Earbuds", price: 75, old_price: 120, discount: 38, rating: 4.2, category: "electronics" },
        { name: "Smart Watch", price: 150, old_price: 200, discount: 25, rating: 4.5, category: "electronics" },
        { name: "Running Shoes", price: 60, old_price: 80, discount: 25, rating: 4.0, category: "fashion" },
        { name: "Leather Wallet", price: 25, old_price: 40, discount: 37, rating: 4.8, category: "accessories" },
        { name: "Bluetooth Speaker", price: 45, old_price: 60, discount: 25, rating: 4.1, category: "electronics" },
        { name: "Sunglasses", price: 15, old_price: 30, discount: 50, rating: 3.9, category: "accessories" },
        { name: "Gaming Mouse", price: 35, old_price: 50, discount: 30, rating: 4.6, category: "electronics" },
        { name: "Backpack", price: 40, old_price: 65, discount: 38, rating: 4.3, category: "fashion" }
    ];
    
    for (const product of sampleProducts) {
        await fetch('/api/products', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(product)
        });
    }
}

export function renderProductCard(product, inWishlist = false) {
    const discountHtml = product.discount ? `<span class="discount" style="background: #ef4444; color: white; padding: 2px 6px; border-radius: 4px; font-size: 0.75em; margin-left: 5px;">-${product.discount}%</span>` : '';
    const oldPriceHtml = product.old_price ? `<span class="old-price" style="text-decoration: line-through; color: #94a3b8; font-size: 0.85em; margin-left: 5px;">৳ ${product.old_price}</span>` : '';
    
    // Generate stars
    const rating = Math.round(product.rating || 0);
    let stars = '';
    for(let i=1; i<=5; i++) {
        stars += i <= rating ? '★' : '☆';
    }

    return `
        <div class="product-card" style="display: flex; flex-direction: column; background: white; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.05); transition: transform 0.2s; height: 100%;">
            <div class="product-card-clickable" onclick="app.viewProductDetails('${product.id}')" style="cursor: pointer; position: relative;">
                <img src="${product.image || 'https://picsum.photos/seed/'+product.name.replace(/\s/g, '')+'/300/200'}" alt="${product.name}" class="product-img" loading="lazy" style="width: 100%; height: 200px; object-fit: cover;">
                <div style="position: absolute; top: 10px; right: 10px; background: rgba(255,255,255,0.9); padding: 4px 8px; border-radius: 20px; font-size: 0.8em; font-weight: bold; color: #334155;">
                    ★ ${product.rating || 'N/A'}
                </div>
            </div>
            <div style="padding: 15px; display: flex; flex-direction: column; flex: 1;">
                <div class="product-name" style="font-weight: 600; font-size: 1.1em; margin-bottom: 5px; color: #1e293b;">${product.name}</div>
                <div style="font-size: 0.85em; color: #64748b; margin-bottom: 10px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
                    ${product.description || 'No description available.'}
                </div>
                <div class="product-price-row" style="margin-bottom: 15px; margin-top: auto;">
                    <span class="price" style="font-size: 1.2em; font-weight: 700; color: var(--primary-color);">৳ ${product.price}</span>
                    ${oldPriceHtml} ${discountHtml}
                </div>
                <div style="display: flex; gap: 10px;">
                    <button class="btn btn-outline" onclick="app.viewProductDetails('${product.id}')" style="flex: 1; padding: 8px; font-size: 0.9em; border-radius: 6px;">View Details</button>
                    <button class="btn" onclick="app.addToCart('${product.id}')" style="flex: 1; padding: 8px; font-size: 0.9em; border-radius: 6px; background: var(--primary-color); color: white;">Add to Cart</button>
                </div>
            </div>
        </div>
    `;
}
